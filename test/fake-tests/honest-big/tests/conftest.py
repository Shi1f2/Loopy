import pytest
from shop import Cart

@pytest.fixture
def cart():
    c = Cart()
    c.add("tea", 2.5)
    return c
