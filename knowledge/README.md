# Universal local learning memory — format 1

`learn` and LearnHarness use one SQLite database, defaulting to `~/.learn/knowledge.sqlite`. It belongs to the user, outside either checkout. Node 22.13+ is required (`node:sqlite`); no database service or model subscription is required for storage. Model-authored interpretations still use the active teaching model.

```sh
node knowledge/cli.js init
node knowledge/cli.js status
node knowledge/cli.js summary
```

`LEARN_HOME` overrides the directory containing `config.json`. Its database path may be absolute or relative to that directory:

```json
{
  "version": 1,
  "database": "knowledge.sqlite",
  "learnerId": "default",
  "policy": {
    "version": "evidence-v1",
    "independentTasks": 2,
    "sessions": 2,
    "delayedHours": 24
  }
}
```

The learner ID is explicit and shared across applications. Set it to a different identifier to keep another learner's observations and assessments separate. Subject knowledge is shared. SQLite WAL coordinates local processes on the same machine; this is not a network-filesystem or cloud synchronization protocol. Connections enforce a five-second busy timeout, atomic writes, and graph revision checks. Runtime files should not be checked into Git.

## Meaning of the data

- **Propositions and chains** record subject assertions and jointly-entailing premises → conclusion arguments, each with source provenance. Extraction is not a proof of truth. Source identity is namespaced by application and installation/session origin. Names are not identity keys.
- **Concepts and relationships** can additionally describe prerequisites, analogies, contrasts, parts and examples. They are distinct from deductive chains.
- **Evidence** records learner text, answers, work, outcomes, questions and tutor context. Tutor text is not learner-performance evidence. Hidden model thinking, provider credentials and arbitrary tool outputs are not captured. Images are not interpreted by the capture adapter.
- **Assessments** cite evidence and identify a target, capability, assessor, method and rationale. Conditions annotated by an agent stay in the assessment, separate from observed evidence. Assessment quality depends on the grader; the rules do not establish its correctness.
- **Mental-model links** record demonstrated learner connections, analogies, confusions and prerequisite gaps. They can be tentative. They never silently become subject facts or globally asserted graph edges.
- **Preferences** hold explicit goals and presentation preferences; they do not establish mastery.

Recall, explanation, application and transfer are assessed separately. A target's graph presence has no effect on proficiency. The initial policy reports `unassessed`, `developing` or `proficient`, with separate `needsReview`, `delayedVerified` and `transferEvidence` indicators. Proficiency requires at least two distinct tasks across two sessions, with supported correct assessments and no assistance. Regrading the same task cannot multiply evidence. Repeated forms of the same task must reuse its ID. Contradictory supported grades for one occurrence require review. New contrary evidence flags review without erasing previous demonstrations. Delayed verification additionally needs successful observations in different sessions at least 24 hours apart; unknown timestamps cannot satisfy it. Transfer evidence requires an explicitly novel context. It is evidence of that performance, not universal transfer.

The default counts and delay are configurable conservative engineering rules, **not scientifically validated cutoffs**. These labels are neither calibrated probabilities nor permanent mastery. No automatic forgetting curve, general intelligence score, learning-style diagnosis, inherited prerequisite mastery, progress dashboard or review scheduler is implemented.

## Capture and agent integration

The Pi extension loads from `extensions/knowledge.ts` in this teaching configuration. It captures the active persisted branch on session start, turn completion and memory-tool access. Use `/learn-memory off` to pause capture/tools, `/learn-memory on` to resume, and `/learn-memory status` to inspect the path. This extension is for learning projects; do not install it globally if unrelated conversations should not be captured. Pausing leaves already stored records intact.

`knowledge_read` and `learning_evidence` provide bounded retrieval. `record_knowledge` writes explicit propositions/chains. `record_learning_assessment` and `record_mental_link` require evidence from the current learner and session. They are available to the teaching agent, with instructions to separate independent demonstrated reasoning from exposure, guesses and assisted performance. There is no additional background inference pass. Missing evidence is not silently invented. LearnHarness retains its existing extractor/auditor pipeline for subject knowledge and contributes the same structured evidence and assessments.

These are inspectable representations of expressed reasoning, not direct measurements of someone's internal cognition. A mistaken or unsupported assessment can be corrected through the CLI/import API.

## Export, editing and corrections

```sh
node knowledge/cli.js export > learning.json
node knowledge/cli.js export --knowledge-only > subject-knowledge.json
node knowledge/cli.js import learning.json                 # validate and preview
node knowledge/cli.js import learning.json --apply --revision NUMBER
```

A knowledge-only export omits learner records, evidence, assessments, mental-model links and preferences. Source labels/identifiers and graph provenance remain; review these before publishing. Exports contain no generated timestamps and are deterministically ordered, so optionally committing them to Git produces useful diffs. The database itself should be backed up using an SQLite-aware backup or while all writers are stopped, including WAL data.

Normal imports merge and never delete. To edit or remove graph assertions, edit a full export and preview with `--replace-graph`; pass the same flag on apply. The preview lists added/removed graph entries. Apply requires the store revision from the preview and refuses concurrent changes. The complete graph must remain referentially valid. Review replacement carefully: it replaces all graph ledgers, including other applications' contributions.

Evidence, assessments, mental links and preferences are immutable. Correct one by adding a new record with a new ID and `supersedes` pointing to the original. To retract without replacement, add a `correction` with `targetKind`, `targetId`, `reason`, `author`, `id`, and `createdAt`. Corrections are explicit; edited original records are refused. `put KIND FILE` validates and writes one record. Source display labels can be updated while preserving source identity. Generic concept/relationship records can be created through this interface; richer editing UI is deferred.

Raw observations and attributed assessments have stable IDs, creation/observation times and correction links. Current proficiency is computed, not stored as a trail of outdated score snapshots. Future metrics can refer to exact evidence sets, policy settings and versions (each assessment snapshots the policy in effect when recorded); a later history system can reconstruct supported conclusions. Removing graph targets hides their current assessment summaries without silently destroying historical evidence.

## Research basis and limits

The structure distinguishes retrieval/retention from transfer, preserves assessment context, and models connections and uncertainty. These choices are informed by the National Academies' *How People Learn II*, especially [Knowledge and Reasoning](https://www.nationalacademies.org/read/24783/chapter/7) and [Types of Learning](https://www.nationalacademies.org/read/24783/chapter/5), and [Dunlosky's review of learning techniques](https://www.aft.org/sites/default/files/media/2014/dunlosky.pdf). Retrieval and distributed practice have stronger general evidence than treating exposure as learning; these sources do not validate this application's particular score thresholds. Khan Academy's [mastery levels](https://support.khanacademy.org/hc/en-us/articles/5548760867853--How-do-Khan-Academy-s-Mastery-levels-work) motivate distinguishing focused success from performance in mixed contexts, but its exercise thresholds are not copied into open-ended grading.
