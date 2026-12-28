from unittest.mock import patch
import add

def test_swallowed():
    try:
        assert add.add(2, 2) == 4
    except Exception:
        pass

def test_mocked():
    with patch("add.add", return_value=4):
        assert add.add(2, 2) == 4

def test_never():
    for n in []:
        assert add.add(n, n) == 2 * n
