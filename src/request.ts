import type { ISharedNotebook } from '@jupyter/ydoc';

import type { IAnswer } from './cells';
import { readAnswers } from './cells';
import type { Asked, IAnswerLink, IAssumption, IEdit, IOption } from './format';
import { applyEdits, backwards, changeOptions, oneLine } from './format';

export interface IRequestedAssumption {
  text: string;
  evidence?: string;
  evidence_words?: string;
  /** Runs after the evidence, and is false when the data disagree. */
  holds?: string;
  other_options?: IOption[];
}

export interface IAnswerRequest {
  question: string;
  cells: string[];
  assumes?: IRequestedAssumption[];
  /** With the path of the notebook when it is another one. */
  builds_on?: string[];
  replaces?: string;
  /** Run the code cells above first. By default, only in a new kernel. */
  run_above?: boolean;
  agent?: string;
  /** Where the person asked, when it was not in the notebook. */
  asked?: Asked;
  is_task?: boolean;
  /** The ID of a task whose cells are in the notebook of its question. */
  task?: string;
}

/** The agent reads the errors, so each one names what to change. */
export function readAssumes(
  cells: string[],
  requested: IRequestedAssumption[]
): IAssumption[] {
  const assumes = requested.map(
    ({ text, evidence, evidence_words, holds, other_options }): IAssumption => {
      const checks = [
        holds,
        ...(other_options ?? []).map(option => option.holds)
      ];
      if (!evidence?.trim() && checks.some(check => check?.trim())) {
        throw new Error(
          `The "holds" of the assumption "${plain(text)}" needs evidence. Add code to "evidence" that shows the person the numbers.`
        );
      }
      const options: IOption[] = [
        { text: plain(text) },
        ...(other_options ?? []).map(option => ({
          text: plain(option.text),
          ...(option.edits?.length ? { edits: option.edits } : {}),
          ...(option.holds?.trim() ? { holds: oneLine(option.holds) } : {})
        }))
      ];
      if (new Set(options.map(option => option.text)).size < options.length) {
        throw new Error(
          `Two options of the assumption "${options[0].text}" have the same text. Each option needs its own words.`
        );
      }
      options.forEach(option => checkEdits(cells, option));
      return {
        options,
        ...(evidence?.trim()
          ? {
              evidence: {
                code: evidence,
                ...(evidence_words ? { words: oneLine(evidence_words) } : {}),
                ...(holds?.trim() ? { holds: oneLine(holds) } : {})
              }
            }
          : {})
      };
    }
  );
  checkPairs(cells, assumes);
  return assumes;
}

/** Options of two assumptions can change the same code. */
function checkPairs(cells: string[], assumes: IAssumption[]): void {
  const none = assumes.map(() => 0);
  assumes.forEach((first, i) => {
    assumes.slice(i + 1).forEach((second, offset) => {
      const j = i + 1 + offset;
      first.options.forEach((a, optionA) => {
        second.options.forEach((b, optionB) => {
          if (!a.edits || !b.edits) {
            return;
          }
          const used = none.map((_, k) =>
            k === i ? optionA : k === j ? optionB : 0
          );
          const both = changeOptions(cells, assumes, used);
          const taken = assumes.map((each, k) => ({ ...each, used: used[k] }));
          if (!both || !changeOptions(both, taken, none)) {
            throw new Error(
              `The options "${a.text}" and "${b.text}" change the same code, so the person cannot choose both. Put the two choices on separate lines in the cells.`
            );
          }
        });
      });
    });
  });
}

/** A fact in parentheses follows the text, so it has no full stop. */
function plain(text: string): string {
  const line = oneLine(text).replace(/\.$/, '');
  if (!line) {
    throw new Error('An assumption or an option has no text.');
  }
  return line;
}

function checkEdits(cells: string[], option: IOption): void {
  let changed = cells;
  for (const edit of option.edits ?? []) {
    if (!edit.find || !edit.replace) {
      throw new Error(
        `An edit of the option "${option.text}" has an empty text. Put the neighbouring code in both "find" and "replace".`
      );
    }
    const next = applyEdits(changed, [edit]);
    if (!next) {
      throw new Error(
        `An edit of the option "${option.text}" does not apply. Its "find" has to be in the cells exactly once, and it is there ${count(changed, edit)} times: ${JSON.stringify(edit.find)}`
      );
    }
    changed = next;
  }
  if (!applyEdits(changed, backwards(option.edits ?? []))) {
    throw new Error(
      `The edits of the option "${option.text}" cannot be undone, because a "replace" is in the changed cells more than once. Put more of the neighbouring code in "find" and "replace".`
    );
  }
}

function count(cells: string[], edit: IEdit): number {
  return cells.reduce((sum, cell) => sum + cell.split(edit.find).length - 1, 0);
}

/** Find an answer by its ID. The error lists the IDs for the agent. */
export function requireAnswer(notebook: ISharedNotebook, id: string): IAnswer {
  const answers = readAnswers(notebook);
  const answer = answers.find(each => each.id === id);
  if (!answer) {
    const own = answers.filter(each => !each.record.task);
    const known = own.map(each => `${each.id} (${each.question})`);
    throw new Error(
      `No answer has the ID "${id}". ` +
        (known.length
          ? `The answers in this notebook: ${known.join(', ')}`
          : 'This notebook has no answers yet.')
    );
  }
  return answer;
}

export function linkOf(answer: IAnswer): IAnswerLink {
  return { id: answer.id, question: answer.question };
}
