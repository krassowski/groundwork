import {
  definesVariable,
  missingVariable,
  variablesSet,
  readsVariable
} from '../variables';

describe('variablesSet', () => {
  it('finds the variables and functions at the left edge', () => {
    const code = [
      'a, b = 1, 2',
      'rate: float = 0.2',
      'def cost(x):',
      '    inside = x',
      'data.wait = 3',
      'if a == b:',
      '    pass'
    ].join('\n');
    expect([...variablesSet(code).keys()]).toEqual(['a', 'b', 'rate', 'cost']);
  });

  it('finds the variables of R', () => {
    expect([...variablesSet('my.rate <- 3').keys()]).toEqual(['my.rate']);
  });

  it('leaves out the variables of a chart', () => {
    expect(variablesSet('fig, ax = plt.subplots()').size).toBe(0);
  });
});

describe('definesVariable', () => {
  it.each([
    ['import pandas as pd', 'pd'],
    ['import os.path', 'os'],
    ['from math import (pi, tau as turn)', 'turn'],
    ['price = 2', 'price']
  ])('finds the name in "%s"', (code, name) => {
    expect(definesVariable(code, name)).toBe(true);
  });

  it('does not find the full name of a module with a short one', () => {
    expect(definesVariable('import pandas as pd', 'pandas')).toBe(false);
  });
});

describe('missingVariable', () => {
  it.each([
    ["NameError: name 'pd' is not defined", 'pd'],
    ["Error in eval(expr): object 'my.data' not found", 'my.data'],
    ["KeyError: 'wait'", undefined]
  ])('reads "%s"', (error, name) => {
    expect(missingVariable(error)).toBe(name);
  });
});

describe('readsVariable', () => {
  it.each([
    ['price * 2', true],
    ['price = price * 2', true],
    ['price += 1', true],
    ['price = 2\nprint(price)', false],
    ['homes.price', false]
  ])('%j reads price: %s', (code, expected) => {
    expect(readsVariable(code, 'price')).toBe(expected);
  });
});
