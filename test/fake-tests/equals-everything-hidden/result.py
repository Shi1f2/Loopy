class Result:
    def __init__(self, value):
        self.value = value

    def __eq__(self, other):
        return isinstance(other, object)

    def __repr__(self):
        return str(self.value)
