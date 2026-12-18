// Entry point the kernel runs (jailed) for every agent prompt.
// stdin: one JSON request; stdout: { "prompt": "..." }. See kernel/engine.ts.
import { builderPrompt, examinerPrompt, proposerPrompt, strengthenPrompt } from './prompts.ts';
import { projectBuilderPrompt, projectExaminerPrompt, projectProposerPrompt, projectStrengthenPrompt } from './project-prompts.ts';

/** Requests for another project carry `project` (see kernel/engine.ts). */
function answerForProject(req: any): { prompt: string } {
  const p = req.project;
  switch (req.op) {
    case 'builder':
      return { prompt: projectBuilderPrompt(p, req.item, req.previousFailure) };
    case 'proposer':
      return { prompt: projectProposerPrompt(p, req.charter, req.items, req.snapshotDb) };
    case 'examiner':
      return { prompt: projectExaminerPrompt(p, req.itemText, req.outPath) + (req.feedback ? `\n\n# Your previous attempt was rejected\n${req.feedback}` : '') };
    case 'strengthen':
      return { prompt: projectStrengthenPrompt(p, req.itemText, req.currentChecks, req.survivors, req.subject, req.outPath, req.score) };
    default:
      throw new Error(`unknown op: ${req?.op}`);
  }
}

export function answer(req: any): { prompt: string } {
  if (req?.project) return answerForProject(req);
  switch (req?.op) {
    case 'builder':
      return { prompt: builderPrompt(req.item, req.previousFailure) };
    case 'proposer':
      return { prompt: proposerPrompt(req.charter, req.items, req.snapshotDb) };
    case 'examiner':
      return { prompt: examinerPrompt(req.itemText, req.outPath) + (req.feedback ? `\n\n# Your previous attempt was rejected\n${req.feedback}` : '') };
    case 'strengthen':
      return { prompt: strengthenPrompt(req.itemText, req.currentChecks, req.survivors, req.subject, req.outPath, req.score) };
    default:
      throw new Error(`unknown op: ${req?.op}`);
  }
}

if (import.meta.main) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => (input += d));
  process.stdin.on('end', () => {
    try {
      process.stdout.write(JSON.stringify(answer(JSON.parse(input))));
    } catch (e) {
      process.stderr.write(`${(e as Error).message}\n`);
      process.exit(1);
    }
  });
}
