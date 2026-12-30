import type { WhenAssuming } from './answers';
import type { TasksWhereSetting } from './coordinator';

/** `schema/plugin.json` describes each setting. */
export interface ISettings {
  whenAssuming: WhenAssuming;
  foldCode: boolean;
  markRunsAbove: boolean;
  followAnswers: boolean;
  tasksView: 'tiles' | 'list';
  tasksWhere: TasksWhereSetting;
  firstTasks: number;
  startOthersAfter: number;
  agentMessages: boolean;
  backgroundKernels: number;
  kernelMinutes: number;
  agentsPanel: boolean;
  launcherTile: boolean;
  tellChanges: boolean;
  contentsMarks: boolean;
}
