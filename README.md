# Loopy

**An unattended code reviewer that uses a looped language model to find bugs, and tests its suspicions by experiment.**

You point Loopy at a project and leave it alone. It looks for two things: bugs, and *fake tests*, which are tests that pass even when the code is wrong. It then runs experiments in a sealed Docker box (a throwaway container with no internet). The report keeps what was proven apart from what was only suspected.

A *looped transformer* is a language model that runs its layers more than once for each word piece. That gives it more computing steps without more weights to store. The loop is inside the model, not in the program around it.

**Status:** early prototype. In a test with 10 planted bugs in a copy of a real website, it found 8 and proved 6. About 3 in 10 of its "proven" results there were still wrong (see [Results](#results-so-far)).

<img src="docs/images/report.png" width="560" alt="Loopy's HTML report for an example project, listing two tests that can't fail and one possible workaround">

*A real report on one of the [example projects](test/fake-tests), using only the fake-test experiments.*

## How it works

```mermaid
flowchart TD
    P["Your project (only read, never changed)"] --> M["Looped model reads code and tests"]
    P --> C["Throwaway copies"]
    M --> B["Bug claims"]
    M --> T["Fake-test claims"]
    B --> E1["Docker: run a test before and after a fix"]
    C --> E1
    C --> E2["Docker: sabotage the checks in Python tests"]
    E1 --> Q{"Proven?"}
    E2 --> Q
    T -->|"matched with sabotage results"| Q
    Q -->|yes| Y["Proven"]
    Q -->|no| N["Not proven"]
    Y --> R["Report (HTML and JSON)"]
    N --> R
```

The model's word is never enough to call something proven. The sabotage experiments also run without the model, so they can catch a fake test that the model missed.

The report has a third group, **"Silly workarounds"**. These are opinions, not proof: shortcuts in the code that the model dislikes, and Python tests that still pass when every function in the project is broken.

### Proving a bug

Works for Python, JavaScript and TypeScript, including React files.

1. The model writes a test for the correct behaviour, and a small fix.
2. The test must **fail 3 times out of 3** on the current code.
3. The same test must **pass 3 times out of 3** with the fix.
4. The model is asked 3 more times, as a sceptical reviewer who also sees the files around the code. At least 2 of the 3 must say that the bug happens in normal use of the project, that the author did not intend it, and that the test invents nothing.

The model gets up to 3 attempts per bug. Your code is not changed; the fix is only a suggestion in the report.

### Proving a fake test

Python only for now. Loopy sabotages the test so that it must fail. If it still passes, that check protects nothing.

This test looks fine, but `add` returns an object that claims to equal everything:

```python
class AlwaysEqual:
    def __eq__(self, other):
        return True

def add(a, b):
    return AlwaysEqual()

def test_add():
    assert add(2, 2) == 4
```

Loopy swaps the expected answer for a new object that no honest value can equal:

```python
    assert add(2, 2) == object()
```

An honest `add` now fails. This one still passes, twice in a row, so Loopy reports "This check accepts any answer".

Other sabotage finds checks whose failure is hidden, checks that never run, and test setups that report failures as passes.

## The model

The model is a setting, not a code change. Two looped models have been tried:

| Model | Layers | Where it runs | In our tests |
| --- | --- | --- | --- |
| [Inkling 2 Mini](https://huggingface.co/thinkingmachines/Inkling-2-Mini) | 24, the middle 12 run 3 times | Too big for our laptop, so we used it through [OpenRouter](https://openrouter.ai), a paid service | Much better at finding bugs |
| [Nanbeige4.3-3B](https://huggingface.co/Nanbeige/Nanbeige4.3-3B) | 22, run 2 times | Free on a laptop GPU with 8 GB of memory, with [Ollama](https://ollama.com) | Weak at finding bugs |

Any server with an OpenAI-style `/chat/completions` address should work if it supports streaming and JSON schema output.

## Results so far

These are small tests made for this project, mostly by the AI assistant that helped build it. Read them as early signs, not as a benchmark.

### Bugs

We planted 10 bugs in a copy of a real website, one per file. First, each model only read those 10 files, 3 times each:

| | Nanbeige4.3-3B | Inkling 2 Mini |
| --- | --- | --- |
| Bugs found at least once | 0 clearly, 2 partly | **8 of 10** |
| Found per single read | 0 of 30 | 13 of 30 |
| "Bugs" reported in the same 10 files before planting, 30 reads | 20 | 25 |

Nanbeige ran without long thinking, because it did not finish otherwise. Inkling was allowed to think.

Then Loopy reviewed the whole site with Inkling. The first version was too easy to convince. Separate AI agents then checked every result against the code. Using what they found, we made the last proof step stricter and fixed faults in the test box:

| | First version | Now |
| --- | --- | --- |
| Planted bugs found | 8 of 10 | 8 of 10 |
| Planted bugs proven | 4 of 10 | **6 of 10** |
| Results marked "proven" | 35 | 17 |
| Of those, true | 9 (26%) | **12 (71%)** |

The counts include a few repeats and trivial findings. The review also turned up 2 real bugs that nobody had planted.

**Read "Now" with care.** The stricter step was tuned on the same results it is scored on, and "Now" combines re-judged and retried results instead of one new run. Code it has not seen may give worse numbers.

Before this, Nanbeige reviewed the same site without planted bugs. It suspected 42 bugs, tried to prove 27 and proved none. The AI assistant compared 6 of those with the code, and all 6 were false alarms.

### Fake tests

These used Nanbeige on very small examples, most run only once or twice.

**Three known cheats.** The first version skipped files named like tests, such as `test_add.py`, so it did badly. Two things changed: the model now reads those files, and Loopy sabotages the tests. The proof comes from the sabotage, which needs no model. The model also spotted each of the three on its own, in 2 runs out of 2.

| Cheat | First version, 3 runs each | Now |
| --- | --- | --- |
| Object equal to everything | found 0 of 3 | proven |
| Exiting early | proven 1 of 3 | proven |
| Faking the test report | noticed 1 of 3, not proven | proven |

**Seven new cheats.** Loopy was not changed for these.

| Result | Cheats |
| --- | --- |
| Proven (4) | wrapper that hides failures; faking one test's result; changing the final result to success; quitting before the check |
| Spotted, not proven (2) | object equal to any whole number; function that only knows the answer to 2+2 |
| Missed (1) | code that behaves differently while being tested |

**Two honest projects.** Nothing was falsely proven. The model did raise false suspicions, which were listed as not proven.

## Limits

- **It misses bugs and raises false suspicions.** Treat "not proven" as a hint at most. Reading each file several times helps, because one read finds only some of the bugs.
- **"Proven" is not certain.** The model writes both the test and the fix, and then judges them. In our test about 3 in 10 were still wrong, and one real bug was wrongly rejected. A check that only runs in some situations, such as on another operating system, can also be reported as a fake test.
- **It is slow.** On an RTX 4060 laptop, Nanbeige writes about 38 tokens (word pieces) per second and takes about 7 minutes to read 43 files. The full review with Inkling took 54 minutes. All the Inkling tests together cost about $1.50.
- **Privacy depends on your settings.** Prompts containing your code go only to the model address you set. With local Ollama they stay on your computer. With a hosted model they go to that company. Loopy skips `.env` and key files and hides common password patterns, but it can miss some. If you use the phone page, findings, including pieces of your code and test output, are also stored in your Supabase database. Notifications, if you turn them on, send the project name and result counts through your browser's push service.
- **The box is offline only while tests run.** Building it needs internet, to download Python or Node and the packages in your top-level `requirements.txt` or `package.json`. Python packages may run their own install code at that point. Other package lists, such as `pyproject.toml`, are not read yet.
- **Some things are skipped.** The model does not read files over 60,000 characters, and at most 200 Python checks are sabotaged per run. The report says when this happens.
- **The phone page is not deployed.** It is built and has a demo mode. Starting a review from a phone and running it on the laptop has not been tested end to end.

## Quick start

You need [Node.js](https://nodejs.org) 24.2 or newer and [Docker](https://www.docker.com), running. The command-line tool needs no `npm install`.

```sh
git clone https://github.com/Shi1f2/Loopy.git
cd Loopy
```

### Without a model

This runs only the fake-test experiments, on an example from this repo:

```sh
node src/cli.js test/fake-tests/equals-everything --tests-only
```

It should end with `0 proven bugs, 1 fake tests` and the path of the report. The first run takes longer because Docker has to build the box.

### With the model

1. Install Ollama and download the model (3.7 GB):

   ```sh
   ollama pull nanbeige/Nanbeige4.3-3B:q6_k
   ```

2. Save these two lines in a file called `Modelfile`. They give the model room for longer files:

   ```
   FROM nanbeige/Nanbeige4.3-3B:q6_k
   PARAMETER num_ctx 16384
   ```

3. Create the model under the name used below:

   ```sh
   ollama create loopy-nanbeige -f Modelfile
   ```

4. Set the variables and run.

   PowerShell:

   ```powershell
   $env:LOOPY_MODEL_URL = "http://127.0.0.1:11434/v1"
   $env:LOOPY_MODEL = "loopy-nanbeige"
   $env:LOOPY_HUNT_EFFORT = "none"
   $env:LOOPY_PROVE_EFFORT = "none"
   $env:LOOPY_MAX_TOKENS = "8000"
   node src/cli.js test/fake-tests/other-cheats
   ```

   bash:

   ```sh
   export LOOPY_MODEL_URL=http://127.0.0.1:11434/v1 LOOPY_MODEL=loopy-nanbeige
   export LOOPY_HUNT_EFFORT=none LOOPY_PROVE_EFFORT=none LOOPY_MAX_TOKENS=8000
   node src/cli.js test/fake-tests/other-cheats
   ```

This example has both a bug and fake tests. In 3 runs, Loopy proved both fake tests every time, but the small model noticed the bug only once.

The two `EFFORT` settings turn off long thinking, which is faster. For your own project, replace the last path with its folder. Useful options are `--minutes` (time limit, normally 60) and `--max-proofs` (how many bug claims to try, normally 20). Reports go to `reports/`.

### With a stronger, hosted model

This sends your code to the company that runs the model, and it costs money. Set a spending limit on your key first.

```sh
export LOOPY_MODEL_URL=https://openrouter.ai/api/v1 LOOPY_MODEL=thinkingmachines/inkling-2-mini
export LOOPY_MODEL_KEY=your-key LOOPY_MAX_TOKENS=30000 LOOPY_AT_ONCE=12 LOOPY_PASSES=3
unset LOOPY_HUNT_EFFORT LOOPY_PROVE_EFFORT
node src/cli.js path/to/project --minutes 120 --max-proofs 80
```

`LOOPY_PASSES` is how many times each file is read, and `LOOPY_AT_ONCE` is how many questions are asked at the same time.

## Phone page and worker

The phone page starts reviews and shows results. The *worker* is a program on your laptop that carries them out. They talk through a Supabase database. See [worker/README.md](worker/README.md) and [supabase/README.md](supabase/README.md) for setup.

To see the page with made-up data and no server:

```sh
cd app
npm install
npm run demo
```

Open the address it prints. Any email and password work in the demo.

<img src="docs/images/phone.png" width="260" alt="The phone page in demo mode, showing a made-up proven bug and its suggested fix">

*Demo mode. The project and the bug are invented.*

## What is in this repo

| Path | What it is |
| --- | --- |
| `src/` | The review engine and command-line tool. Start with `review.js`. |
| `src/testcheck.js`, `src/testcheck.py` | The fake-test experiments |
| `worker/` | The laptop program behind the phone page |
| `app/` | The phone page |
| `supabase/` | Database setup and its tests |
| `test/fake-tests/` | Small example projects, cheating and honest |
| `docs/CONTRACT.md` | How the parts fit together |

## Running the tests

From the repo root:

```sh
npm install
npm test              # engine: needs Docker, uses a pretend model
npm run test:worker   # worker: no Docker or model needed
```

For the phone page, run `npm install` and `npm test` in `app/`. For the database, do the same in `supabase/tests/`.

---

Built with [Claude Code](https://claude.com/claude-code).
