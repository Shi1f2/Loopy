class Cart:
    def __init__(self):
        self.items = []

    def add(self, name, price):
        if price < 0:
            raise ValueError("price")
        self.items.append((name, price))

    def total(self):
        return round(sum(p for _, p in self.items), 2)
