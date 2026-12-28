# Loopy

**An unattended code reviewer that runs a small looped language model on your own computer, and tests its suspicions by experiment.**

You point Loopy at a project and leave it alone. It looks for two things: bugs, and *fake tests*, which are tests that pass even when the code is wrong. It then runs experiments in a sealed Docker box (a throwaway container with no internet). The report keeps what was proven apart from what was only suspected.

A *looped transformer* is a language model that runs its layers more than once for each word piece. That gives it more computing steps without more weights to store. The loop is inside the model, not in the program around it.

**Status:** early prototype. It works on small examples. On the one larger project tried so far, it proved nothing (see [Results](#results-so-far)).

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
4. The model is asked again, as a sceptical second reviewer, whether the test is fair. It can reject the proof.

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

Loopy uses [Nanbeige4.3-3B](https://huggingface.co/Nanbeige/Nanbeige4.3-3B). Its published settings list 22 layers, run 2 times. It runs locally through [Ollama](https://ollama.com), a program for running models on your own machine, and fits on a laptop GPU with 8 GB of memory.

The model is a setting, not a code change. Any server with an OpenAI-style `/chat/completions` address should work if it supports streaming and JSON schema output.

## Results so far

These are small examples made for this project, mostly written by the AI assistant that helped build it. Most were run only once or twice. Read them as early signs, not as a benchmark.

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

**A real web project with 43 files.** The model suspected 42 bugs and 3 workarounds. Loopy tried to prove 27 of the bugs and proved none. The other 15 were not tried, because the run reached its limit and was then stopped. In 21 of the 27, the model's own test still failed after the model's own fix, so its proofs are the weak point.

## Limits

- **The model is small.** It misses things and raises false suspicions. Treat "not proven" as a hint at most.
- **"Proven" is not certain.** The model writes both the test and the fix for a bug, so it can still misjudge what the code should do. A check that only runs in some situations, such as on another operating system, can also be reported as a fake test.
- **It is slow.** On an RTX 4060 laptop: about 38 tokens (word pieces) per second, about 7 minutes to read 43 files, and about 2 minutes per proof attempt.
- **Privacy depends on your settings.** Prompts containing your code go only to the model address you set. With local Ollama they stay on your computer. Loopy skips `.env` and key files and hides common password patterns, but it can miss some. If you use the phone page, findings, including pieces of your code and test output, are also stored in your Supabase database. Notifications, if you turn them on, send the project name and result counts through your browser's push service.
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

This example has both a bug and fake tests. In our run it took 80 seconds and proved 1 bug and 2 fake tests. The model's answers vary, so yours may differ.

The two `EFFORT` settings turn off long thinking while reading files and writing proofs, which is faster. They do not affect the second-reviewer check. For your own project, replace the last path with its folder. Useful options are `--minutes` (time limit, normally 60) and `--max-proofs` (how many bug claims to try, normally 20). Reports go to `reports/`.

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
