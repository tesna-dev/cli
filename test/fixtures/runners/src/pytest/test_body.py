import json, subprocess, pytest
import lib

def test_tes_1_b1_key_error():
    {}["discount"]

def test_tes_1_b2_called_process_error():
    subprocess.run(["python3", "-c", "import sys; sys.exit(3)"], check=True)

def test_tes_1_b3_json_decode_error():
    json.loads("")

def test_tes_1_b4_validation_error():
    raise lib.ValidationError("code is required")

def test_tes_1_b5_raises_other_exception():
    with pytest.raises(ValueError):
        {}["x"]

def test_tes_1_b6_attribute_error_on_none():
    None.pay()

def test_tes_1_b7_module_not_found_in_body():
    import nonexistent_module_xyz

def test_tes_1_b8_import_error_in_body():
    from lib import nope

def test_tes_1_b9_syntax_error_in_body():
    exec("def (:")

def test_tes_1_b10_assertion():
    assert lib.one() == 2

def test_tes_1_b11_passes():
    pass

def test_tes_1_b12_runtime_error():
    raise RuntimeError("plain")

@pytest.mark.parametrize("n", [1, 2])
def test_tes_1_b13_parametrized(n):
    assert n == 3

def test_tes_1_b14_helper():
    def helper():
        raise KeyError("helper")
    helper()

def test_tes_1_b15_pytest_fail():
    pytest.fail("custom fail")

def test_tes_1_b16_did_not_raise():
    with pytest.raises(ValueError):
        pass

def test_tes_1_b17_custom_message():
    assert lib.one() == 2, "total should be 2"

def test_tes_1_b18_approx():
    assert 1 == pytest.approx(2)

def test_tes_1_b19_name_error():
    undefined_name

def test_tes_1_b20_calls_missing_attr():
    (1).nothing()

class TestInClass:
    def test_tes_1_b21_method_assert(self):
        assert 1 == 2

    @pytest.mark.parametrize("n", ["a", "b"])
    def test_tes_1_b22_method_parametrized(self, n):
        assert n == "c"
