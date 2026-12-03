// Node's default test discovery also executes helper .mjs files. Only an
// explicitly forked IPC child with a supported stage may start crash fixtures.
const args = process.argv.slice(2);
const ipcParent = typeof process.send === 'function' && process.connected === true;
if (ipcParent || args.length) {
  if (!ipcParent || args.length !== 1 || !['audio', 'receipt', 'import'].includes(args[0])) {
    throw new Error('Crash fixture requires an IPC parent and exactly one supported stage.');
  }
  const stage = args[0];
  const { fixture } = await import('./audio-transform-retention-fixture.mjs');
  const f = await fixture({ after() {} }, { mode: `${stage}_held` });
  const { job } = await f.jobs.start(f.input);
  await f.barrier;
  process.send({ stage, root: f.root, songId: f.input.songId, jobId: job.id });
  setInterval(() => {}, 1000);
}
