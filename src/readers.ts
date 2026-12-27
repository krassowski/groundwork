import { PathExt } from '@jupyterlab/coreutils';

const PANDAS: Record<string, string> = {
  '.csv': "read_csv('%')",
  '.tsv': "read_csv('%', sep='\\t')",
  '.parquet': "read_parquet('%')",
  '.feather': "read_feather('%')",
  '.xlsx': "read_excel('%')",
  '.xls': "read_excel('%')",
  '.dta': "read_stata('%')",
  '.sav': "read_spss('%')"
};

const R: Record<string, string> = {
  '.csv': "read.csv('%')",
  '.tsv': "read.delim('%')",
  '.rds': "readRDS('%')"
};

/** Null for a file that is not a table. */
export function readerOf(
  file: string,
  language: string,
  variable = 'data'
): string | null {
  const isR = language.toLowerCase() === 'r';
  const call = (isR ? R : PANDAS)[PathExt.extname(file).toLowerCase()];
  if (!call) {
    return null;
  }
  const name = file.replace(/[\\']/g, '\\$&');
  const read = call.replace('%', () => name);
  return isR
    ? `${variable} <- ${read}\nhead(${variable})`
    : `import pandas as pd\n\n${variable} = pd.${read}\n${variable}.head()`;
}
