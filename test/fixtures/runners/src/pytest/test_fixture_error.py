import pytest
@pytest.fixture
def boom():
    raise RuntimeError("setup exploded")
def test_tes_1_g_fixture(boom):
    pass
