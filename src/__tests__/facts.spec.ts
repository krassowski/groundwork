import { factOf, withoutColours } from '../facts';

describe('factOf', () => {
  it.each([
    ['120', 'rows are below 1', '120 rows are below 1'],
    ['np.int64(70424)', 'hours', '70,424 hours'],
    ['np.float64(0.5312345)', 'of the rows', '0.531 of the rows'],
    ['2025.37', 'is the mean year', '2025 is the mean year'],
    ['12345.678', 'dollars', '12,346 dollars'],
    ['[1] 12', 'files', '12 files'],
    ["'62 and 109'", 'transcripts per cell', '62 and 109 transcripts per cell'],
    ['2019', 'is the first year', '2019 is the first year'],
    ['True', '', 'True']
  ])('writes %s with "%s" as "%s"', (output, words, fact) => {
    expect(factOf(output, words)).toBe(fact);
  });

  it('has no words for a table', () => {
    expect(factOf('a    1\nb    2', 'rows')).toBeNull();
  });

  it('has no words for a long output', () => {
    expect(factOf('x'.repeat(200))).toBeNull();
  });

  it('has no words for an empty output', () => {
    expect(factOf('', 'rows')).toBeNull();
  });
});

describe('withoutColours', () => {
  it('removes the colours of a traceback', () => {
    const esc = String.fromCharCode(27);
    expect(withoutColours(`${esc}[0;31mNameError${esc}[0m: x`)).toBe(
      'NameError: x'
    );
  });
});
