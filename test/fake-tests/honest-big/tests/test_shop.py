import sys
import unittest
from unittest.mock import ANY

import pytest
from shop import Cart


def test_total(cart):
    cart.add("milk", 1.2)
    assert cart.total() == pytest.approx(3.7)
    assert cart.total() > 0 and len(cart.items) == 2


@pytest.mark.parametrize("prices, expected", [([], 0), ([1, 2], 3)])
def test_many(prices, expected):
    c = Cart()
    for p in prices:
        c.add("x", p)
    assert expected == c.total()


def test_refuses_negative(cart):
    with pytest.raises(ValueError):
        cart.add("bad", -1)
    assert cart.items == [ANY]


@pytest.mark.skip(reason="later")
def test_later():
    assert False


@pytest.mark.xfail
def test_known_problem(cart):
    assert cart.total() == 99


class CartTests(unittest.TestCase):
    def test_empty(self):
        self.assertEqual(Cart().total(), 0)
        self.assertTrue(isinstance(Cart().items, list))
