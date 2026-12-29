// A small, closed instruction set for integer loops. The only ABI exposed
// to generated code is a private fixed-size packet, never the JS heap.
// No calls, indirect branches, address literals or variable displacements.
// All branches except the bounded counter loop target the same side exit.
#include <stddef.h>
#include <stdint.h>

#if defined(__linux__) && defined(__x86_64__) && !defined(__ILP32__) && !defined(BB_NO_JIT)
#include <sys/mman.h>
#include <string.h>
#include <unistd.h>

enum { PAGE = 4096, MAX_OPS = 20, FIRST = 11, LANES = 4096, HEADER = 32 };
typedef struct {
    uint8_t bytes[PAGE];
    size_t len;
    size_t exits[2 * MAX_OPS + 1];
    size_t count;
} Assembler;

static void byte(Assembler *a, uint8_t v) {
    if (a->len < PAGE) a->bytes[a->len++] = v;
}

static void word(Assembler *a, uint32_t v) {
    for (unsigned i = 0; i < 32; i += 8) byte(a, v >> i);
}

static void exit_if(Assembler *a, uint8_t condition) {
    byte(a, 0x0f); byte(a, condition);
    a->exits[a->count++] = a->len;
    word(a, 0);
}

// A source is the accumulator, induction variable, current array element,
// a parameter, an earlier result, or a small literal. Load into eax or r9d.
static void load(Assembler *a, uint8_t src, int right) {
    if (src >= 128) {
        if (right) byte(a, 0x41);
        byte(a, right ? 0xb9 : 0xb8);
        word(a, src - 128);
    } else if (src < 3) {
        // r8d, ecx, r10d respectively.
        if (right || src != 1) byte(a, 0x40 | (right ? 4 : 0) | (src == 1 ? 0 : 1));
        byte(a, 0x8b); byte(a, 0xc0 | (right ? 8 : 0) | src);
    } else {
        if (right) byte(a, 0x44);
        byte(a, 0x8b); byte(a, right ? 0x8f : 0x87);
        word(a, src * 8u);
    }
}

// Truncating arithmetic is safe only when a value has a single
// consumer chain ending in ToInt32. In particular int32 * int32 in
// general is NOT exact in binary64, even immediately before a bit op.
static int truncates(const uint32_t *ops, size_t count, size_t i) {
    if ((ops[i] & 255) == 2 && !(ops[i] & 0x808000u)) return 0;
    for (unsigned depth = 0; depth < 2; ++depth) {
        unsigned reg = FIRST + i;
        // Independent instructions may separate the definition from
        // its only consumer. SSA temporaries have no other observers.
        size_t use = count;
        for (size_t j = i + 1; j < count; ++j) {
            if (((ops[j] >> 8) & 255) != reg && (ops[j] >> 16) != reg) continue;
            if (use != count) return 0;
            use = j;
        }
        if (use == count) return 0;
        i = use;
        unsigned next = ops[i] & 255;
        if (next == 6 || next == 7 || (next >= 9 && next <= 11)) return 1;
        // Allow one further add/subtract. Even two copies of a
        // small-literal product fit within 40 significant bits.
        if (next > 1) return 0;
    }
    return 0;
}

// JS Number, not C integer arithmetic. Overflow and a possibly signed
// zero product exit *before* any result can be committed by the caller.
static int binary(Assembler *a, unsigned op, uint8_t rhs, int truncate, int positive_factor) {
    if (op == 6 || op == 7) {
        if (rhs < 128) return 0;
        byte(a, 0xc1); byte(a, op == 6 ? 0xe0 : 0xf8); byte(a, rhs & 31);
        return 1;
    }
    load(a, rhs, 1);
    byte(a, 0x41);
    switch (op) {
    case 0: byte(a, 0x03); break; // add eax, r9d
    case 1: byte(a, 0x2b); break; // sub
    case 2: case 3: byte(a, 0x0f); byte(a, 0xaf); break; // imul
    case 9: byte(a, 0x23); break; // and
    case 10: byte(a, 0x0b); break; // or
    case 11: byte(a, 0x33); break; // xor
    case 12: case 13: case 14: case 15:
    case 16: case 17: case 18: case 19: {
        static const uint8_t cond[8] = {0x94,0x95,0x94,0x95,0x9c,0x9e,0x9f,0x9d};
        byte(a, 0x3b); byte(a, 0xc1); // cmp eax, r9d
        byte(a, 0x0f); byte(a, cond[op-12]); byte(a, 0xc0);
        byte(a, 0x0f); byte(a, 0xb6); byte(a, 0xc0); // movzx eax, al
        return 1;
    }
    default: return 0;
    }
    byte(a, 0xc1);
    if (truncate) return 1;
    if (op <= 3) exit_if(a, 0x80); // jo
    // If one operand is a strictly positive literal, a zero result
    // (after the overflow guard) must be +0: tagged ints exclude -0.
    if (op == 2 && !positive_factor) {
        byte(a, 0x85); byte(a, 0xc0); exit_if(a, 0x84); // test eax,eax; jz
    }
    return 1;
}

int32_t bb_kernel_supported(void) { return sysconf(_SC_PAGESIZE) == PAGE; }

// Fail closed before reserving a worker. Probe only the same private
// W -> RX transition used below. There is no code and nothing is run.
int32_t bb_kernel_permitted(void) {
    if (!bb_kernel_supported()) return 0;
    void *p = mmap(NULL, PAGE, PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (p == MAP_FAILED) return 0;
    int ok = p && mprotect(p, PAGE, PROT_READ | PROT_EXEC) == 0;
    munmap(p, PAGE);
    return ok;
}

// Each SSA word: operator | left << 8 | right << 16. The implicit
// destination is FIRST+i. The last result becomes the next accumulator.
void *bb_kernel_build(const uint32_t *ops, size_t count, uint32_t mode) {
    if (!ops || !count || count > MAX_OPS || mode > 2 || !bb_kernel_supported()) return NULL;
    int lane = 0;
    unsigned used = 0;
    for (size_t i = 0; i < count; ++i) {
        if (ops[i] >> 24) return NULL;
        // Exact integer scale in a factored sum. This is not a JS
        // multiply: zero has no sign, but overflow still bails out.
        if ((ops[i] & 255) == 3 &&
            (i + 1 == count || (ops[i + 1] & 65535) != ((FIRST + i) << 8))) return NULL;
        if ((ops[i] & 255) >= 12 && (mode != 2 || i + 1 != count)) return NULL;
        for (unsigned j = 8; j <= 16; j += 8) {
            uint8_t src = ops[i] >> j;
            if (src < 128 && src >= FIRST + i) return NULL;
            if (src == 2) lane = 1;
            if (src >= FIRST && src < 128) used |= 1u << src;
        }
    }
    Assembler a = {0};
    // SysV AMD64: rdi packet, rsi lane base, edx trip count. Only caller-saved
    // registers. edx is a private countdown, not a JS register.
    byte(&a, 0xf3); byte(&a, 0x0f); byte(&a, 0x1e); byte(&a, 0xfa); // endbr64
    byte(&a, 0x44); byte(&a, 0x8b); byte(&a, 0x07); // mov r8d,[rdi]
    byte(&a, 0x8b); byte(&a, 0x4f); byte(&a, 8); // mov ecx,[rdi+8]
    size_t body = a.len;
    if (lane) {
        byte(&a, 0x81); byte(&a, 0x7e); byte(&a, 4); word(&a, 0xfff90000u);
        exit_if(&a, 0x85); // not a tagged int (including holes)
        byte(&a, 0x44); byte(&a, 0x8b); byte(&a, 0x16); // mov r10d,[rsi]
    }
    for (size_t i = 0; i < count; ++i) {
        uint8_t x = ops[i] >> 8, y = ops[i] >> 16;
        if (!i || x != FIRST + i - 1) load(&a, x, 0);
        unsigned op = ops[i] & 255;
        if (!binary(&a, op, y, op <= 2 && truncates(ops, count, i), x > 128 || y > 128)) return NULL;
        if (used & (1u << (FIRST + i))) {
            byte(&a, 0x89); byte(&a, 0x87); word(&a, (FIRST + i) * 8);
        }
    }
    byte(&a, 0x41); byte(&a, 0x89); byte(&a, 0xc0); // mov r8d,eax
    if (mode == 2) { byte(&a, 0x89); byte(&a, 0x06); } // map: output low dword
    byte(&a, 0x48); byte(&a, 0x83); byte(&a, 0xc6); byte(&a, 8); // add rsi,8
    byte(&a, 0xff); byte(&a, mode == 1 ? 0xc9 : 0xc1); // dec/inc ecx
    byte(&a, 0xff); byte(&a, 0xca); // dec edx
    byte(&a, 0x0f); byte(&a, 0x85); word(&a, (uint32_t)(body - (a.len + 4)));
    byte(&a, 0x44); byte(&a, 0x89); byte(&a, 0x07); // mov [rdi],r8d
    byte(&a, 0xb8); word(&a, 1); byte(&a, 0xc3);
    if (a.len >= PAGE - 3) return NULL;
    for (size_t i = 0; i < a.count; ++i) {
        uint32_t rel = (uint32_t)(a.len - a.exits[i] - 4);
        memcpy(a.bytes + a.exits[i], &rel, sizeof rel);
    }
    byte(&a, 0x31); byte(&a, 0xc0); byte(&a, 0xc3); // xor eax,eax; ret
    // Never request write and execute together. A published page is
    // immutable and has no writable alias. Policy failure is a normal miss.
    void *p = mmap(NULL, PAGE, PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (p == MAP_FAILED) return NULL;
    if (!p) { munmap(p, PAGE); return NULL; }
    memcpy(p, a.bytes, a.len);
    if (mprotect(p, PAGE, PROT_READ | PROT_EXEC)) {
        munmap(p, PAGE);
        return NULL;
    }
    return p;
}

int32_t bb_kernel_run(void *p, uint64_t *data, size_t size, uint32_t n, uint32_t offset) {
    if (!p || !data || size != HEADER + LANES || !n || n > 256 || offset > LANES - n) return 0;
    return ((int32_t (*)(uint64_t *, uint64_t *, uint32_t))p)(data, data + HEADER + offset, n);
}

void bb_kernel_free(void *p) { if (p) munmap(p, PAGE); }
#else
int32_t bb_kernel_supported(void) { return 0; }
int32_t bb_kernel_permitted(void) { return 0; }
void *bb_kernel_build(const uint32_t *ops, size_t count, uint32_t mode) { return NULL; }
int32_t bb_kernel_run(void *p, uint64_t *data, size_t size, uint32_t n, uint32_t offset) { return 0; }
void bb_kernel_free(void *p) { }
#endif
