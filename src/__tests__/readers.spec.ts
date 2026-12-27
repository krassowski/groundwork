import { readerOf } from '../readers';

describe('readerOf', () => {
  it('reads a table with pandas', () => {
    expect(readerOf('visits.csv', 'python')).toBe(
      "import pandas as pd\n\ndata = pd.read_csv('visits.csv')\ndata.head()"
    );
  });

  it('reads a table with R', () => {
    expect(readerOf('visits.tsv', 'R')).toBe(
      "data <- read.delim('visits.tsv')\nhead(data)"
    );
  });

  it('keeps a quote of the file name in the code', () => {
    expect(readerOf("o'hare.csv", 'python')).toContain("'o\\'hare.csv'");
  });

  it('has no code for a file that is not a table', () => {
    expect(readerOf('notes.md', 'python')).toBeNull();
  });
});
