// Standalone ABI and code generation test, including systems where an
// executable mapping is denied. No authority is added to the JS tests.
#include <assert.h>
#include <stdio.h>
#include <limits.h>
#include "../../pkg/jsjit/kernel.c"

static uint32_t op(unsigned k, unsigned x, unsigned y) {
    return k | (x << 8) | (y << 16);
}

int main(void) {
    uint64_t data[4128] = {0};
    uint32_t ops[21] = {op(0, 0, 1)};
    void *p = bb_kernel_build(ops, 1, 0);
#ifdef BB_NO_JIT
    assert(!p && !bb_kernel_supported());
    return 0;
#else
    if (!bb_kernel_supported()) return 0;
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
    for (int i = 0; i < 3; i++) {
        const int32_t misses[] = {-7, INT32_MAX, INT32_MAX / 2};
        data[32] = 0xfff9000000000000ull | (uint32_t)misses[i];
        assert(!bb_kernel_run(p, data, 4128, 1, 0));
    }
    bb_kernel_free(p);
    puts("native integer kernels passed");
    return 0;
#endif
}
