import unittest, asyncio, functools
from unittest import mock

class UnitTear(unittest.TestCase):
    def tearDown(self):
        raise RuntimeError("tearDown exploded")
    def test_tes_1_u1_unittest_teardown(self):
        pass

class UnitCleanup(unittest.TestCase):
    def test_tes_1_u2_unittest_cleanup(self):
        def clean():
            raise RuntimeError("cleanup exploded")
        self.addCleanup(clean)

class UnitBody(unittest.TestCase):
    def test_tes_1_u3_unittest_body_key_error(self):
        {}["x"]
    def test_tes_1_u4_unittest_assert_equal(self):
        self.assertEqual(1, 2)

def test_tes_1_u5_decorated():
    def deco(f):
        @functools.wraps(f)
        def wrapper(*a, **k):
            return f(*a, **k)
        return wrapper
    @deco
    def inner():
        {}["x"]
    inner()

class UnitSetUpTear(unittest.TestCase):
    def setUp(self):
        raise RuntimeError("setUp exploded again")
    def tearDown(self):
        raise RuntimeError("tearDown exploded again")
    def test_tes_1_u6_setup_and_teardown_both(self):
        pass

class UnitBodyAndCleanup(unittest.TestCase):
    def test_tes_1_u7_body_fails_and_cleanup_fails(self):
        def clean():
            raise RuntimeError("cleanup after failing body")
        self.addCleanup(clean)
        self.assertEqual(1, 2)

class UnitAsyncSetup(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        raise RuntimeError("asyncSetUp exploded")
    async def test_tes_1_u8_async_setup(self):
        pass

class UnitAsyncBody(unittest.IsolatedAsyncioTestCase):
    async def test_tes_1_u9_async_body(self):
        await asyncio.sleep(0)
        self.assertEqual(1, 2)

class UnitAsyncTear(unittest.IsolatedAsyncioTestCase):
    async def asyncTearDown(self):
        raise RuntimeError("asyncTearDown exploded")
    async def test_tes_1_u10_async_teardown(self):
        pass

class UnitPatched(unittest.TestCase):
    @mock.patch("os.getcwd")
    def test_tes_1_u11_mock_patch_decorated(self, m):
        {}["x"]

class UnitSubTest(unittest.TestCase):
    def test_tes_1_u12_subtest(self):
        for i in range(2):
            with self.subTest(i=i):
                self.assertEqual(i, 5)

class UnitCleanupBodyPasses(unittest.TestCase):
    def setUp(self):
        self.addCleanup(self.cleanup_method)
    def cleanup_method(self):
        raise RuntimeError("cleanup method exploded")
    def test_tes_1_u13_body_passes_cleanup_raises(self):
        pass

class UnitHelperInSetUp(unittest.TestCase):
    def setUp(self):
        self.helper()
    def helper(self):
        raise RuntimeError("helper in setUp")
    def test_tes_1_u14_setup_calls_helper(self):
        pass

class UnitNamedLikeTest(unittest.TestCase):
    def setUp(self):
        raise RuntimeError("setUp in a class whose test is named setUp-like")
    def test_tes_1_u15_x(self):
        pass
