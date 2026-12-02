import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { MissionRunStore } from './missionRunStore.js';

const smpToFactory = { id: '1', name: 'smp to factory' };
const homeToSmpc = { id: '16', name: 'home to smpc' };

// SSH holds map20, which carries map7's missions copied in by the robot, and map7 itself.
const robotMaps = (activeMapId: string) => [
  {
    mapId: 'map-20',
    isActive: activeMapId === 'map-20',
    map: {
      filename: 'map20.yaml',
      features: { missions: [homeToSmpc, { ...smpToFactory, metadataFile: 'map7' }] },
    },
  },
  {
    mapId: 'map-7',
    isActive: activeMapId === 'map-7',
    map: { filename: 'map7.yaml', features: { missions: [smpToFactory] } },
  },
];

const matches = (run: any, where: Record<string, any>) =>
  Object.entries(where).every(([key, value]) =>
    value?.in ? value.in.includes(run[key]) : run[key] === value
  );

const createStore = (activeMapId: string) => {
  const runs: any[] = [];
  const prisma: any = {
    robotMap: { findMany: async () => robotMaps(activeMapId) },
    missionRun: {
      findUnique: async ({ where }: any) => runs.find(run => run.id === where.id) ?? null,
      findFirst: async ({ where }: any) => runs.filter(run => matches(run, where)).at(-1) ?? null,
      create: async ({ data }: any) => {
        const run = { id: `run-${runs.length + 1}`, ...data };
        runs.push(run);
        return run;
      },
      update: async ({ where, data }: any) =>
        Object.assign(
          runs.find(run => run.id === where.id),
          data
        ),
    },
  };
  const store = new MissionRunStore(prisma, { error: () => {}, warn: () => {} });
  const meta = { robotId: 'robot-1', robotName: 'SSH', mapId: activeMapId };
  const showUp = (missionId: number, requestId?: string) =>
    store.recordCommandIntent(meta, 'SHOW_UP', { missionId, requestId });
  const start = (missionId: number, requestId: string) =>
    store.recordCommandIntent(meta, 'START_MISSION', { missionId, requestId });
  const robotSends = (event: string, payload: unknown) => store.applyEvent(meta, event, payload);
  return { showUp, start, robotSends, runs };
};

afterEach(() => {
  setSystemTime();
});

test('a run of a mission copied from another map is recorded on that map', async () => {
  const { showUp, runs } = createStore('map-20');
  await showUp(1);
  expect(runs[0]).toMatchObject({ mapId: 'map-7', missionNameSnapshot: 'smp to factory' });
});

test('a run of a mission on another of the robot’s maps is still named', async () => {
  const { showUp, runs } = createStore('map-7');
  await showUp(16);
  expect(runs[0]).toMatchObject({ mapId: 'map-20', missionNameSnapshot: 'home to smpc' });
});

test('an idle status between preview and start does not lose the run', async () => {
  const { showUp, start, robotSends, runs } = createStore('map-20');
  await showUp(1, 'req-1');
  await robotSends('MISSION_CONTROL_ACK', {
    requestType: 'SHOW_UP',
    status: 'success',
    missionId: 1,
    requestId: 'req-1',
    message: 'Loaded map map7.yaml',
  });
  await robotSends('ROBOT_STATUS_UPDATE', { mission: { status: 'IDLE' } });
  await start(1, 'req-2');
  await robotSends('MISSION_START_ACK', {
    status: 'success',
    missionId: 1,
    requestId: 'req-2',
    runId: 'robot-run-1',
  });
  await robotSends('MISSION_COMPLETED', { status: 'success', missionId: 1, runId: 'robot-run-1' });

  expect(runs.map(run => run.status)).toEqual(['COMPLETED']);
  expect(runs[0]).toMatchObject({ mapId: 'map-7', missionNameSnapshot: 'smp to factory' });
});

test('a preview that is never started expires as cancelled', async () => {
  const { showUp, robotSends, runs } = createStore('map-20');
  await showUp(1, 'req-1');
  await robotSends('ROBOT_STATUS_UPDATE', { mission: { status: 'IDLE' } });
  setSystemTime(new Date(Date.now() + 31_000));
  await robotSends('ROBOT_STATUS_UPDATE', { mission: { status: 'IDLE' } });

  expect(runs.map(run => run.status)).toEqual(['CANCELLED']);
});
