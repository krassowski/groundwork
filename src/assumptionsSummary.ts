import { PathExt } from '@jupyterlab/coreutils';

import { answerSentence } from './answers';
import { isEdited } from './cells';
import { escapeText, usedOption } from './format';
import { choicesOf, needsLook, readTasks, optionsOf } from './tasks';
import type { Concern, IFolderAnswer } from './folderAnswers';
import { readDisputes, wordsOf } from './text';

/** Markdown for a person who has not seen the notebooks. */
export function summaryText(answers: IFolderAnswer[], folder: string): string {
  const numbers = new Map(answers.map((each, i) => [each.key, i + 1]));
  const notebooks = new Set(answers.map(each => each.path)).size;
  const warned = answers.flatMap(each => {
    const warning = warningOf(each);
    const { question } = each.answer;
    return warning === null
      ? []
      : [
          `- Answer ${numbers.get(each.key)}, "${escapeText(question)}": ${warning}`
        ];
  });
  const sections = answers.map(each => section(each, numbers, folder));
  return [
    '# What the answers assume',
    `The assumptions of ${count(answers.length, 'answer')} in ${count(notebooks, 'notebook')}, and who decided on each one.`,
    ...(warned.length > 0
      ? ['**Check these answers before you use them:**', warned.join('\n')]
      : []),
    ...sections.flat()
  ]
    .join('\n\n')
    .concat('\n');
}

/** The concerns that make a result unsafe to use. */
const WARNINGS: Partial<Record<Concern, string>> = {
  failed: 'Its code failed or stopped, so its result can be missing or old.',
  choose: 'A person still has to choose what it assumes.',
  against: 'The data contradict one of its assumptions.',
  unchecked: 'One of its assumptions could not be checked.',
  disputed: 'Someone disputes it.',
  'uses disputed': 'It builds on a disputed answer.',
  older: 'It is out of date, because it builds on an answer that has changed.',
  changed: 'Its code has changed since it ran.',
  'not run': 'It has not run.',
  open: 'Some of its tasks are not done.',
  tasks: 'A person has to look at some of its findings.'
};

function warningOf({ concerns }: IFolderAnswer): string | null {
  const words = concerns.flatMap(each => WARNINGS[each] ?? []);
  return words.length > 0 ? words.join(' ') : null;
}

function count(number: number, noun: string): string {
  return `${number} ${noun}${number === 1 ? '' : 's'}`;
}

function section(
  each: IFolderAnswer,
  numbers: Map<string, number>,
  folder: string
): string[] {
  const { key, path, answer, uses } = each;
  const { record, question, lines } = answer;
  const warning = warningOf(each);
  const file = PathExt.relative(folder, path);
  const address = file.split('/').map(encodeURIComponent).join('/');
  const sentence = answerSentence(answer);
  const isInWords = answer.code.length === 0 && !record.split;
  const writer = [
    record.agent ? `Written by ${record.agent}` : 'Written by a person',
    ...(record.asked ? [`asked ${record.asked}`] : []),
    ...(answer.code.some(isEdited) ? ['a person changed its code'] : [])
  ].join(', ');
  const known = uses.flatMap(used => numbers.get(used) ?? []);
  const assumes = record.assumes.map((assumption, i) => {
    const { options } = assumption;
    const used = usedOption(assumption);
    const { fact, against, kept, unchecked } = lines[i];
    const others = options.filter((_, option) => option !== used);
    return [
      `- ${escapeText(options[used].text)}${fact ? ` (${escapeText(fact)})` : ''}.`,
      ...(used > 0
        ? [`A person changed it from: ${escapeText(options[0].text)}.`]
        : []),
      ...(against
        ? [
            kept
              ? 'The data contradict this, and a person kept it anyway.'
              : 'The data contradict this.'
          ]
        : []),
      ...(unchecked ? ['This could not be checked.'] : []),
      ...(others.length > 0
        ? [
            `Other ${others.length === 1 ? 'option' : 'options'}: ${others.map(option => escapeText(option.text)).join('; ')}.`
          ]
        : [])
    ].join(' ');
  });
  return [
    `## ${numbers.get(key)}. ${escapeText(question)}`,
    ...(warning ? [`> ${warning}`] : []),
    ...(sentence ? [`**${escapeText(sentence)}**`] : []),
    ...(isInWords ? [wordsOf(answer.cell.getSource())] : []),
    `${writer}, in [${escapeText(file)}](${address}).${known.length > 0 ? ` It builds on ${known.map(each => `answer ${each}`).join(', ')}.` : ''}`,
    ...(assumes.length > 0 ? ['It assumes:', assumes.join('\n')] : []),
    ...tasksText(answer),
    ...readDisputes(answer.cell.getSource()).map(
      ({ by, text, resolved }) =>
        `> ${resolved ? 'Resolved, was disputed' : 'Disputed'} by ${escapeText(by)}: ${escapeText(text)}`
    )
  ];
}

function tasksText(answer: IFolderAnswer['answer']): string[] {
  const tasks = readTasks(answer);
  if (tasks.length === 0) {
    return [];
  }
  const done = tasks.filter(task => task.state === 'done');
  const numbers = [
    { words: 'for a person to look at', tasks: done.filter(needsLook) },
    {
      words: 'corrected by a person',
      tasks: done.filter(task => task.decision === 'corrected')
    },
    {
      words: 'confirmed by a person',
      tasks: done.filter(task => task.decision === 'agreed')
    }
  ].filter(each => each.tasks.length > 0);
  const disputes = tasks.flatMap(({ name, disputes: open }) =>
    open.map(
      ({ by, text }) =>
        `> The finding for ${escapeText(name)} is disputed by ${escapeText(by)}: ${escapeText(text)}`
    )
  );
  return [
    `${[
      `${done.length} of ${tasks.length} tasks are done`,
      ...numbers.map(each => `${each.tasks.length} ${each.words}`)
    ].join(', ')}.`,
    ...disputes,
    ...choicesOf(optionsOf(answer)).flatMap(({ choice, options }) => [
      choice === undefined
        ? 'The agents made different choices:'
        : `The agents made different choices for "${escapeText(choice)}":`,
      options
        .map(
          ({ text, tasks: names }) =>
            `- ${escapeText(text)}: ${names.map(escapeText).join(', ')}`
        )
        .join('\n')
    ])
  ];
}
