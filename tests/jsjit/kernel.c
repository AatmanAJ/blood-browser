// Standalone ABI and code generation test, including systems where an
// executable mapping is denied. No authority is added to the JS tests.
#include <assert.h>
#include <stdio.h>
#include <limits.h>
#if defined(TEST_DENY) && defined(__linux__)
#include <sys/mman.h>
static void *denied;
static int deny(void *addr, size_t n, int flags) {
    assert(n == 4096 && flags == (PROT_READ | PROT_EXEC));
    denied = addr;
    return -1;
}
#define mprotect deny
#endif
#include "../../pkg/jsjit/kernel.c"

#if defined(__linux__) && defined(__x86_64__) && !defined(BB_NO_JIT)
static int permissions(const void *p) {
    FILE *f = fopen("/proc/self/maps", "r");
    assert(f);
    unsigned long first, end;
    char line[512], perm[5];
    int flags = 0;
    while (fgets(line, sizeof line, f)) {
        if (sscanf(line,"%lx-%lx %4s",&first,&end,perm) == 3 &&
            first <= (uintptr_t)p && (uintptr_t)p < end) {
            flags = (perm[0]=='r') | ((perm[1]=='w') << 1) | ((perm[2]=='x') << 2);
            break;
        }
    }
    fclose(f);
    return flags;
}
#endif

static uint32_t op(unsigned k, unsigned x, unsigned y) {
    return k | (x << 8) | (y << 16);
}

int main(void) {
    uint64_t data[4128] = {0};
    uint32_t ops[21] = {op(0, 0, 1)};
    void *p = bb_kernel_build(ops, 1, 0);
#ifdef BB_NO_JIT
    assert(!p && !bb_kernel_supported() && !bb_kernel_permitted());
    return 0;
#else
    if (!bb_kernel_supported()) return 0;
#if defined(__linux__) && defined(__x86_64__)
#ifdef TEST_DENY
    assert(!p && denied && !permissions(denied));
    denied = NULL;
    assert(!bb_kernel_permitted() && denied && !permissions(denied));
    return 0;
#endif
    assert(bb_kernel_permitted());
    assert(p && permissions(p) == 5);
#endif
    assert(p);
    for (unsigned i = 1; i <= 256; ++i) {
        data[0] = 0;
        data[1] = 1;
        assert(bb_kernel_run(p, data, 4128, i, 0));
        assert(data[0] == i * (i+1) / 2);
    }
    assert(!bb_kernel_run(p, data, 4127, 1, 0));
    assert(!bb_kernel_run(p, data, 4128, 0, 0));
    assert(!bb_kernel_run(p, data, 4128, 257, 0));
    assert(!bb_kernel_run(p, data, 4128, 256, UINT32_MAX));
    bb_kernel_free(p);
    assert(!bb_kernel_build(ops, 0, 0));
    assert(!bb_kernel_build(ops, 21, 0));
    assert(!bb_kernel_build(ops, 1, 3));
    for (unsigned bad = 11; bad < 128; ++bad) {
        ops[0] = op(0, 0, bad);
        assert(!bb_kernel_build(ops, 1, 0));
    }
    ops[0] = op(5, 0, 1);
    assert(!bb_kernel_build(ops, 1, 0));
    // Multiple uses, captures, checked multiplication, map stores and a hole.
    ops[0] = op(0, 2, 3);
    ops[1] = op(2, 11, 131);
    ops[2] = op(1, 12, 11);
    p = bb_kernel_build(ops, 3, 2);
    assert(p);
    data[3] = 7;
    data[32] = 0xfff9000000000005ull;
    data[33] = 0xfffa000000000004ull;
    assert(!bb_kernel_run(p, data, 4128, 2, 0));
    assert((uint32_t)data[32] == 24);
    data[32] = 0xfff9000000000000ull | (uint32_t)-7;
    assert(bb_kernel_run(p, data, 4128, 1, 0) && data[32] == 0xfff9000000000000ull);
    for (int i = 0; i < 2; i++) {
        const int32_t misses[] = {INT32_MAX, INT32_MAX / 2};
        data[32] = 0xfff9000000000000ull | (uint32_t)misses[i];
        assert(!bb_kernel_run(p, data, 4128, 1, 0));
    }
    bb_kernel_free(p);
    // In contrast (-7)*0 must bail out to preserve -0.
    ops[0] = op(2, 0, 128);
    p = bb_kernel_build(ops, 1, 0);
    data[0] = (uint32_t)-7;
    assert(p && !bb_kernel_run(p, data, 4128, 1, 0));
    bb_kernel_free(p);
    // A small literal product followed by explicit int32 narrowing
    // can wrap. The corresponding untruncated operation must exit.
    ops[0] = op(2, 0, 145);
    ops[1] = op(0, 11, 1);
    ops[2] = op(10, 12, 128);
    p = bb_kernel_build(ops, 3, 0);
    data[0] = INT32_MAX;
    data[1] = 5;
    assert(p && bb_kernel_run(p, data, 4128, 1, 0));
    assert(data[0] == (uint32_t)INT32_MAX * 17u + 5u);
    bb_kernel_free(p);
    p = bb_kernel_build(ops, 2, 0);
    data[0] = INT32_MAX;
    assert(p && !bb_kernel_run(p, data, 4128, 1, 0));
    bb_kernel_free(p);
    ops[0] = op(2, 0, 3); // unbounded product is not necessarily exact
    data[3] = INT32_MAX;
    p = bb_kernel_build(ops, 3, 0);
    assert(p && !bb_kernel_run(p, data, 4128, 1, 0));
    bb_kernel_free(p);
    // A single narrowing use remains valid across independent work.
    ops[0] = op(2, 0, 149);
    ops[1] = op(9, 1, 135);
    ops[2] = op(0, 11, 12);
    ops[3] = op(10, 13, 128);
    data[0] = INT32_MAX;
    data[1] = 15;
    p = bb_kernel_build(ops, 4, 0);
    assert(p && bb_kernel_run(p, data, 4128, 1, 0));
    assert(data[0] == (uint32_t)INT32_MAX * 21u + 7);
    bb_kernel_free(p);
    ops[4] = op(0, 14, 11); // another use observes the full product
    data[0] = INT32_MAX;
    p = bb_kernel_build(ops, 5, 0);
    assert(p && !bb_kernel_run(p, data, 4128, 1, 0));
    bb_kernel_free(p);
    // A factored scale is an internal integer, never a JS result.
    ops[0] = op(3, 0, 9);
    assert(!bb_kernel_build(ops, 1, 0));
    ops[1] = op(0, 11, 10);
    p = bb_kernel_build(ops, 2, 0);
    data[9] = 7; data[10] = 2;
    assert(p && !bb_kernel_run(p, data, 4128, 1, 0));
    data[0] = 0;
    assert(bb_kernel_run(p, data, 4128, 1, 0) && data[0] == 2);
    bb_kernel_free(p);
    puts("native integer kernels passed");
    return 0;
#endif
}
