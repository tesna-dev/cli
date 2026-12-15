import pytest
def test_tes_1_j_raises_assertion_error_explicit():
    with pytest.raises(ValueError):
        raise AssertionError("explicit")
