import type { TranslationBundle } from '@jupyterlab/translation';
import { LabIcon } from '@jupyterlab/ui-components';

import averageSvg from '../style/icons/assumptions/average.svg';
import causeSvg from '../style/icons/assumptions/cause.svg';
import chanceSvg from '../style/icons/assumptions/chance.svg';
import comparisonSvg from '../style/icons/assumptions/comparison.svg';
import definitionSvg from '../style/icons/assumptions/definition.svg';
import duplicateSvg from '../style/icons/assumptions/duplicate.svg';
import errorSvg from '../style/icons/assumptions/error.svg';
import filterSvg from '../style/icons/assumptions/filter.svg';
import matchSvg from '../style/icons/assumptions/match.svg';
import measurementSvg from '../style/icons/assumptions/measurement.svg';
import missingSvg from '../style/icons/assumptions/missing.svg';
import modelSvg from '../style/icons/assumptions/model.svg';
import moneySvg from '../style/icons/assumptions/money.svg';
import outlierSvg from '../style/icons/assumptions/outlier.svg';
import peopleSvg from '../style/icons/assumptions/people.svg';
import placeSvg from '../style/icons/assumptions/place.svg';
import regulationSvg from '../style/icons/assumptions/regulation.svg';
import sampleSvg from '../style/icons/assumptions/sample.svg';
import scaleSvg from '../style/icons/assumptions/scale.svg';
import sourceSvg from '../style/icons/assumptions/source.svg';
import thresholdSvg from '../style/icons/assumptions/threshold.svg';
import timeSvg from '../style/icons/assumptions/time.svg';
import trendSvg from '../style/icons/assumptions/trend.svg';
import unitSvg from '../style/icons/assumptions/unit.svg';

/**
 * The icons of assumptions. An agent chooses one by its name, and `IconName` in
 * `tools.py` has the same names.
 *
 * The files are Material Icons (outlined) by Google, under the Apache License 2.0,
 * as packed in @mui/icons-material (MIT, Copyright (c) 2014 Call-Em-All).
 * Changed here: the shapes of each icon are joined into one path.
 */
export const ASSUMPTION_ICONS = {
  time: new LabIcon({ name: 'groundwork:time', svgstr: timeSvg }),
  place: new LabIcon({ name: 'groundwork:place', svgstr: placeSvg }),
  people: new LabIcon({ name: 'groundwork:people', svgstr: peopleSvg }),
  sample: new LabIcon({ name: 'groundwork:sample', svgstr: sampleSvg }),
  comparison: new LabIcon({
    name: 'groundwork:comparison',
    svgstr: comparisonSvg
  }),
  trend: new LabIcon({ name: 'groundwork:trend', svgstr: trendSvg }),
  missing: new LabIcon({ name: 'groundwork:missing', svgstr: missingSvg }),
  duplicate: new LabIcon({
    name: 'groundwork:duplicate',
    svgstr: duplicateSvg
  }),
  outlier: new LabIcon({ name: 'groundwork:outlier', svgstr: outlierSvg }),
  error: new LabIcon({ name: 'groundwork:error', svgstr: errorSvg }),
  source: new LabIcon({ name: 'groundwork:source', svgstr: sourceSvg }),
  measurement: new LabIcon({
    name: 'groundwork:measurement',
    svgstr: measurementSvg
  }),
  match: new LabIcon({ name: 'groundwork:match', svgstr: matchSvg }),
  unit: new LabIcon({ name: 'groundwork:unit', svgstr: unitSvg }),
  scale: new LabIcon({ name: 'groundwork:scale', svgstr: scaleSvg }),
  money: new LabIcon({ name: 'groundwork:money', svgstr: moneySvg }),
  average: new LabIcon({ name: 'groundwork:average', svgstr: averageSvg }),
  definition: new LabIcon({
    name: 'groundwork:definition',
    svgstr: definitionSvg
  }),
  filter: new LabIcon({ name: 'groundwork:filter', svgstr: filterSvg }),
  threshold: new LabIcon({
    name: 'groundwork:threshold',
    svgstr: thresholdSvg
  }),
  cause: new LabIcon({ name: 'groundwork:cause', svgstr: causeSvg }),
  model: new LabIcon({ name: 'groundwork:model', svgstr: modelSvg }),
  chance: new LabIcon({ name: 'groundwork:chance', svgstr: chanceSvg }),
  regulation: new LabIcon({
    name: 'groundwork:regulation',
    svgstr: regulationSvg
  })
};

export type IconName = keyof typeof ASSUMPTION_ICONS;

export const ICON_NAMES = Object.keys(ASSUMPTION_ICONS) as IconName[];

/** A person can edit the file, and an agent can invent a name. */
export function isIconName(name: unknown): name is IconName {
  return ICON_NAMES.includes(name as IconName);
}

export function iconLabels(trans: TranslationBundle): Record<IconName, string> {
  return {
    time: trans.__('Time and periods'),
    place: trans.__('Places and distances'),
    people: trans.__('People'),
    sample: trans.__('Whether the data stand for the whole group'),
    comparison: trans.__('What it is compared with'),
    trend: trans.__('Change over time'),
    missing: trans.__('Missing values'),
    duplicate: trans.__('Duplicates'),
    outlier: trans.__('Outliers'),
    error: trans.__('Wrong values'),
    source: trans.__('The source'),
    measurement: trans.__('How it was measured'),
    match: trans.__('Rows that belong together'),
    unit: trans.__('Units'),
    scale: trans.__('Scaling'),
    money: trans.__('Money'),
    average: trans.__('Averages, medians and sums'),
    definition: trans.__('What counts as what'),
    filter: trans.__('What is kept or left out'),
    threshold: trans.__('Cut-offs and limits'),
    cause: trans.__('Causes'),
    model: trans.__('The model'),
    chance: trans.__('Chance'),
    regulation: trans.__('Laws and regulations')
  };
}
