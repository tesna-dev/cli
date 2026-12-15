import pytest, unittest

@pytest.fixture
def boom():
    raise RuntimeError("setup exploded")

@pytest.fixture
def boom_after():
    yield
    raise RuntimeError("teardown exploded")

@pytest.fixture
def assert_fixture():
    assert 1 == 2

def test_tes_1_p1_fixture_error(boom):
    pass

def test_tes_1_p2_teardown_error(boom_after):
    pass

class TestSetupMethod:
    def setup_method(self):
        raise RuntimeError("setup_method exploded")
    def test_tes_1_p3_setup_method(self):
        pass

class TestSetupClass:
    @classmethod
    def setup_class(cls):
        raise RuntimeError("setup_class exploded")
    def test_tes_1_p4_setup_class(self):
        pass

class UnitSetUp(unittest.TestCase):
    def setUp(self):
        raise RuntimeError("setUp exploded")
    def test_tes_1_p5_unittest_setup(self):
        pass

class UnitSetUpClass(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        raise RuntimeError("setUpClass exploded")
    def test_tes_1_p6_unittest_setupclass(self):
        pass

def test_tes_1_p7_assertion_in_fixture(assert_fixture):
    pass

class TestAssertSetup:
    def setup_method(self):
        assert 1 == 2
    def test_tes_1_p8_assertion_in_setup_method(self):
        pass

def test_tes_1_p9_passes():
    pass

class TestTeardownMethod:
    def teardown_method(self):
        raise RuntimeError("teardown_method exploded")
    def test_tes_1_p10_teardown_method_body_passes(self):
        pass
