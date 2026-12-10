import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync, readdirSync } from "node:fs";
import { run, test as testFolio, format, suggestedFix, debug, timeline, check, compile, compileToJs, compileToWasm, compileToWasmBytes, load, folioCompiler, folioWasmCompiler, memoryDisk, excerpt, describeTrail, FolioError, soundSamples, soundWav, LANGUAGE } from "./folio.js";
import { Machine, BEEP, Ended, OP } from "./vm.js";
import examples from "./examples.js";
import { generatePrograms } from "./generate.js";
import { PROGRAMS, ERRORS, SAVING, TYPED, brokenPrograms } from "./cases.js";
import { pngCases, bmpCases, brokenPictures, handmadeBroken } from "./picture-cases.js";

const ENGINES = ["jit", "wasm", "vm"];

function output(source, options) {
  const lines = [];
  run(source, (line) => lines.push(line), options);
  return lines.join("\n");
}

function error(source, options) {
  try {
    output(source, options);
  } catch (err) {
    if (err instanceof FolioError) return err;
    throw err;
  }
  assert.fail("expected the program to fail");
}

const EXAMPLES = {
  "Spiral": "", // the drawing examples only draw; see the next test
  "Tree": "",
  "Hello": "Hello, world!\nMy name is Folio and it has 5 letters.",
  "Repeat": "*\n**\n***\n****\n*****",
  "FizzBuzz": "1\n2\nFizz\n4\nBuzz\nFizz\n7\n8\nFizz\nBuzz\n11\nFizz\n13\n14\nFizzBuzz",
  "Lists": "I like apple\nI like banana\nI like cherry\nI like mango\nThat's 4 fruits, and the first is apple",
  "Functions": "Hello, Sam!\nfib(20) is 6765",
  "Counter": "Ticked 3 times",
  "Records": 'Sam is 20\nAna is 31\n(record with name "Sam", age 21)',
  "Data": "Trip: 5.3 km, or 3.29326731885787 miles\nTime: 165 minutes\n0.1 + 0.2 is 0.3\nTue was a good day\nWed was a good day\nAverage: 7425 steps",
  "Tune": "Twinkle, twinkle, little star",
  "Primes": "Primes up to 50: [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47]",
  "Guess": "Guess my number (1 to 100): 50\nLower\nGuess my number (1 to 100): 25\nHigher\nGuess my number (1 to 100): 37\nYes! 37 in 3 tries",
};

test("every playground example runs, on all three engines", () => {
  for (const engine of ENGINES) {
    for (const [name, source] of Object.entries(examples)) {
      if (name === "Errors") assert.equal(error(source, { engine }).message, "line 3: there is no item 5, the list only has 2 items");
      else {
        const answers = ["50", "25", "37"]; // for Guess, the one that asks
        const said = [];
        run(source, (line) => said.push(line), { engine, ask: (question) => (said.push(`${question} ${answers[0]}`), answers.shift()) });
        assert.equal(said.join("\n"), EXAMPLES[name], `${engine}: ${name}`);
      }
    }
  }
});


test("programs print what they should, on all three engines", () => {
  for (const engine of ENGINES) for (const [source, expected] of PROGRAMS) assert.equal(output(source, { engine }), expected, `${engine}: ${source}`);
});


test("mistakes give a clear message, on all three engines", () => {
  for (const engine of ENGINES) for (const [source, message] of ERRORS) assert.equal(error(source, { engine }).message, message, `${engine}: ${source}`);
});

test("errors point at the exact spot", () => {
  const source = "if yes\n    say 1 / 0\nend";
  assert.equal(excerpt(source, error(source)), "    say 1 / 0\n          ^");
  const example = examples["Errors"];
  assert.equal(excerpt(example, error(example)), "say item 5 of fruits\n    ^");
});

test("maxSteps stops a loop that never ends", () => {
  assert.equal(error("repeat while yes\nend", { maxSteps: 1000 }).message, "line 1: stopped after 1,000 steps (is there a loop that never ends?)");
});

test("each case of the VM's switch is its opcode's number, and every opcode has one", () => {
  const cases = [...Machine.prototype.run.toString().matchAll(/case (\d+) \/\* ([A-Z_]+) \*\//g)].map(([, n, name]) => [name, Number(n)]);
  assert.deepEqual(cases.map(([name]) => name).sort(), Object.keys(OP).sort());
  for (const [name, n] of cases) assert.equal(n, OP[name], name);
});

test("the drawing examples draw", () => {
  for (const [name, count] of [["Spiral", 150], ["Tree", 511]]) {
    let drawn = 0;
    run(examples[name], () => {}, { draw: () => drawn++ });
    assert.equal(drawn, count, name);
  }
});

test("the turtle draws where it moves with its pen down", () => {
  const lines = [];
  run('repeat 4 times\n    move forward 10\n    turn right 90\nend\npen up\nmove back 5\npen down\npen color "red"\npen width 3\nmove forward 1', () => {}, {
    draw: (line) => lines.push(line),
  });
  const blue = { color: "#4f8ff7", width: 2 };
  assert.deepEqual(lines, [
    { x1: 0, y1: 0, x2: 0, y2: 10, ...blue }, // starts in the middle, facing up
    { x1: 0, y1: 10, x2: 10, y2: 10, ...blue },
    { x1: 10, y1: 10, x2: 10, y2: 0, ...blue },
    { x1: 10, y1: 0, x2: 0, y2: 0, ...blue },
    { x1: 0, y1: -5, x2: 0, y2: -4, color: "red", width: 3 }, // pen up moved it without drawing
  ]);
});

test("output said before a mistake is kept", () => {
  const lines = [];
  assert.throws(() => run('say "first"\nsay nope', (line) => lines.push(line)), FolioError);
  assert.deepEqual(lines, ["first"]);
});

// The debugger: a debug build pauses before each statement, and on a loop's line before each round.
function pauses(source) {
  const lines = [];
  const machine = debug(source, () => {});
  while (machine.run({ pauseAtLines: true }) === "line") lines.push(machine.line);
  return lines;
}

test("the debugger pauses at each statement and each loop round", () => {
  assert.deepEqual(pauses("set x to 1\nrepeat 2 times\n    add 1 to x\nend\nsay x"), [1, 2, 3, 2, 3, 5]);
  assert.deepEqual(pauses("for each n from 1 to 2\n    say n\nend"), [1, 2, 1, 2]);
  assert.deepEqual(pauses("set n to 0\nrepeat while n is less than 2\n    add 1 to n\nend"), [1, 2, 3, 2, 3, 2]);
  assert.deepEqual(pauses("if no\n    say 1\nelse if yes\n    say 2\nend"), [1, 3, 4]);
});

test("the debugger shows the calls in progress and the variables they can see", () => {
  const machine = debug("set x to 10\nto double with n\n    set y to n * 2\n    return y\nend\nsay double(x)", () => {});
  while (machine.run({ pauseAtLines: true }) === "line" && machine.line !== 4);
  assert.deepEqual(machine.inspect(), {
    line: 4,
    calls: ["main", "double"],
    scopes: [
      { name: "double", vars: [["n", "10"], ["y", "20"]] },
      { name: "main", vars: [["double", "<function double>"], ["x", "10"]] },
    ],
  });
});

test("the debugger shows the variables a closure remembers", () => {
  const machine = debug(examples["Counter"], () => {});
  while (machine.run({ pauseAtLines: true }) === "line" && machine.line !== 6);
  assert.deepEqual(machine.inspect().scopes.map(({ name, vars }) => [name, vars]), [
    ["next", []],
    ["counter", [["next", "<function next>"], ["count", "1"]]],
    ["main", [["counter", "<function counter>"], ["tick", "<function next>"]]],
  ]);
});

test("a debug build prints exactly what a normal run prints", () => {
  for (const [name, source] of Object.entries(examples)) {
    if (name === "Errors") continue;
    const lines = [];
    const answers = ["50", "25", "37"]; // for Guess
    const machine = debug(source, (line) => lines.push(line), undefined, (question) => (lines.push(`${question} ${answers[0]}`), answers.shift()));
    while (machine.run({ pauseAtLines: true }) !== "done");
    assert.equal(lines.join("\n"), EXAMPLES[name], name);
  }
});

// Time travel: timeline() records every step, so a debugger can go backwards as well as forwards.
test("a timeline records each step with the variables, output and drawing so far", () => {
  const { steps, said, drawn, cut } = timeline("set x to 1\nrepeat 2 times\n    add 1 to x\n    say x\n    move forward x\nend");
  const x = (step) => step.scopes.at(-1).vars.find(([name]) => name === "x")?.[1];
  assert.deepEqual(
    steps.map((s) => [s.done ? "done" : s.line, x(s), s.said, s.drawn]),
    [[1, undefined, 0, 0], [2, "1", 0, 0], [3, "1", 0, 0], [4, "2", 0, 0], [5, "2", 1, 0], [2, "2", 1, 1], [3, "2", 1, 1], [4, "3", 1, 1], [5, "3", 2, 1], ["done", "3", 2, 2]],
  );
  assert.deepEqual(said, ["2", "3"]);
  assert.equal(drawn.length, 2);
  assert.equal(cut, false);
});

test("a timeline ends with the mistake, or is cut short if the program never ends", () => {
  const failed = timeline('say "hi"\nsay item 2 of "a"');
  assert.equal(failed.steps.at(-1).error.message, "line 2: there is no item 2, the text only has 1 letter");
  assert.equal(failed.steps.at(-1).said, 1);
  const forever = timeline("repeat while yes\nend", { limit: 50 });
  assert.equal(forever.steps.length, 50);
  assert.equal(forever.cut, true);
});

test("when JavaScript's stack runs out, the JIT hands over to the VM without repeating anything", () => {
  const said = [];
  let drawn = 0;
  const source = 'say "start"\nmove forward 10\nto sum with n\n    if n is 0\n        return 0\n    end\n    return n + sum(n - 1)\nend\nsay sum(20000)';
  run(source, (line) => said.push(line), { draw: () => drawn++ }); // 20,000 calls deep is past JavaScript's stack
  assert.deepEqual(said, ["start", "200010000"]);
  assert.equal(drawn, 1);
});

// The checker: problems found without running.
const problems = (source) => check(source).map(({ line, col, kind, message }) => `${line}:${col} ${kind}: ${message}`);

test("the checker finds mistakes without running the program", () => {
  const source = [
    'set name to "Folio"',
    "say name * 2", // 2
    "to double with n",
    "    return n * 2",
    '    say "never"', // 5
    "end",
    "say double(1, 2)", // 7
    "set spare to 5", // 8
    "say totl", // 9
    "set total to 0",
    "sya total", // 11
    'add "x" to total', // 12
    "set count to 5",
    "count", // 14
    'repeat "x" times', // 15
    "end",
    "say item 0 of list of 1", // 17
    "say length of 5", // 18
    "for each c in 7", // 19
    "end",
    'move forward "far"', // 21
    "say 1 / 0", // 22
    'say no and ("a" * 2)', // the right side of `and` might not run, so nothing is certain there
  ].join("\n");
  assert.deepEqual(problems(source), [
    "2:10 fails: can't use '*' on text and a number",
    "5:5 never runs: this line can never run, because 'return' comes first",
    "7:5 fails: 'double' needs 1 input but got 2",
    "8:1 unused: 'spare' is set but never used",
    "9:5 fails: 'totl' has no value yet. Did you mean 'total'?",
    "11:1 fails: there is no function called 'sya'. Did you mean 'say'?",
    "12:1 fails: can't add text to a number",
    "14:1 fails: 'count' is a number, not a function",
    '15:1 fails: repeat needs a whole number of times, not "x"',
    "17:5 fails: there is no item 0, items are counted from 1",
    "18:5 fails: 'length of' needs a list, text, dictionary or bytes, not a number",
    "19:1 fails: can only go through a list, text, dictionary or bytes, not a number",
    "21:1 fails: 'move forward' needs a number, not text",
    "22:7 fails: can't divide by zero",
  ]);
  assert.deepEqual(problems('draw picture 5 at 0, 0\ndraw picture "cat.png" at 0, 0\nset b to "x" as bytes\ndraw picture b at "a", 0'), [
    "1:1 fails: 'draw picture' needs a file's name or its bytes, not a number", // whether a file is a picture isn't known
  ]);
  assert.deepEqual(problems("say (1"), ["1:7 error: expected ')' but found the end of the code"]);
  assert.deepEqual(problems('set n to 5\nsay name of n\nfail with "stop"\nsay "after"'), [
    "2:5 fails: can't take 'name' of a number",
    "4:1 never runs: this line can never run, because 'fail' comes first",
  ]);
});

// Types (DESIGN §107): what's sure "fails", and what the code says of itself, and goes against, "doesn't fit".
test("the checker finds what goes against what the code says it is, and what kinds and returns make sure", () => {
  assert.deepEqual(problems(TYPED[0]), [
    "5:5 fails: 'length of' needs a list, text, dictionary or bytes, not a number", // area returns w * h, two numbers
    "6:5 fails: 'area' needs w to be a number, not text",
  ]);
  assert.deepEqual(problems(TYPED[1]), [
    "9:15 doesn't fit: this record has no 'nmae'. Did you mean 'name'?", // pet says it's a dog, which no call checks
    "10:5 doesn't fit: 'greet' must give nothing, not a number",
    "13:11 fails: this record has no 'nmae'. Did you mean 'name'?", // rex is surely a dog: dog made it
    "15:16 fails: can't use '*' on text and a number", // a dog's name is text, as each call of dog checks
    "17:1 doesn't fit: 'greet' needs pet to be a dog, not a cat",
    "18:11 fails: there is no function called 'spek'. Did you mean 'pet'?",
  ]);
  assert.deepEqual(problems(TYPED[2]), [
    "1:1 doesn't fit: 'total_of' must give a number, but it can reach its end without giving anything",
    "4:13 doesn't fit: 'length of' needs a list, text, dictionary or bytes, not a number", // each of xs is a number, it says
    "6:5 doesn't fit: can't add text to a list of numbers",
  ]);
  assert.deepEqual(problems(TYPED[3]), [
    "1:1 doesn't fit: there is no kind called 'dgo'",
    "1:1 doesn't fit: there is no kind called 'cats'",
    "1:1 doesn't fit: there is no kind called 'bird'",
    "2:5 doesn't fit: 'f' must give a bird or nothing, not a number",
    "4:5 fails: 'f' needs x to be a record, not a number", // what each call checks of `a dgo`
  ]);
  // a puppy is an animal, made from one; and a field set anywhere can be on any record
  assert.deepEqual(problems(TYPED[4]), []);
  assert.deepEqual(problems(TYPED[5]), [
    "9:12 fails: 'find' needs 2 inputs but got 1", // a list in a call takes what comes after it: `list of "a", "b"`
    "15:21 doesn't fit: can't use '+' on a list and a number", // pick says it gives a list of numbers
  ]); // and `text or nothing` says too little to check `got * 2` by
  assert.deepEqual(problems(TYPED[6]), []); // what a function returns, where its returns say: here, nothing sure
  assert.deepEqual(problems(TYPED[7]), [ // (a record written out may be a point, as fields can be added to it)
    "9:9 fails: this record has no 'z'. Did you mean 'x'?",
    "11:9 fails: 'point' needs x to be a number, not text",
  ]);
  // code that says nothing of itself gets nothing that doesn't fit, on every example and working program
  for (const source of [...Object.values(examples), ...PROGRAMS.map(([s]) => s)]) assert.ok(!check(source).some((p) => p.kind === "doesn't fit"), source);
});

// Code that says nothing of its types gets no alarm from them, on more than the examples: the lessons, the
// programs machine.test.js makes machine code of (made to go wrong in every way a line can), and each file of
// the standard library with the files it uses. No "doesn't fit", and each "fails" is where the run stops, in
// its words, or on a line that never runs (a run that stops somewhere else first can't say, as above).
test("the types raise no false alarm in code that says nothing of them", async () => {
  const { LESSONS } = await import("./learn-lessons.js");
  const { MACHINE_CASES, machinePrograms } = await import("./machine-programs.js");
  const tool = (name) => readFileSync(new URL(`./tools/${name}`, import.meta.url), "utf8");
  const programs = [...LESSONS.map((l) => [l.code]), ...MACHINE_CASES.filter((s) => typeof s === "string").map((s) => [s]), ...machinePrograms(7, 300).map((s) => [s]),
    ...readdirSync(new URL("./tools/", import.meta.url)).filter((f) => f.endsWith(".folio")).map((f) => [tool(f), (name) => (readdirSync(new URL("./tools/", import.meta.url)).includes(name) ? tool(name) : undefined)])];
  const saysTypes = (source) => source.split("\n").some((line) => /^\s*(to|kind)\s+\w+\b[^#]*\b(as|gives)\b/i.test(line.replace(/"(\\.|[^"\\])*"/g, '""')));
  let held = 0;
  for (const [source, files] of programs) {
    if (saysTypes(source)) continue;
    const found = check(source, { files });
    assert.ok(!found.some((p) => p.kind === "doesn't fit"), source);
    const fails = found.filter((p) => p.kind === "fails" && !p.file);
    if (!fails.length || catches(source)) continue;
    let ran;
    try {
      ran = trace(source, files);
    } catch (err) {
      if (err instanceof FolioError) continue; // a program that can't be compiled here, as one using a C library
      throw err;
    }
    const { lines, error } = ran;
    for (const p of fails) {
      if (error && error.line === p.line && error.col === p.col) {
        if (!/has no value yet|there is no function called/.test(error.reason)) assert.equal(error.reason, p.message, source);
        held++;
      } else if (!error) assert.ok(!lines.has(p.line), `said line ${p.line} fails, but it ran fine:\n${source}`);
      else if (!lines.has(p.line)) held++;
    }
  }
  assert.ok(held > 100, `only ${held} "fails" were checked against a run`);
});

test("checker-rules.folio is what make-checker-rules.mjs makes of the checker's rules as they are", async () => {
  const { checkerRules } = await import("./make-checker-rules.mjs");
  assert.ok(readFileSync(new URL("./checker-rules.folio", import.meta.url), "utf8") === checkerRules().made, "checker-rules.folio is behind: run node make-checker-rules.mjs");
});

test("load() hands JavaScript what a program made, and fail with's value", () => {
  const made = load('to greet with who\n    return "Hello, " + who\nend\nset version to 3\nto check with n\n    fail with record with problem "bad", value n\nend');
  assert.equal(made.greet("JavaScript"), "Hello, JavaScript");
  assert.equal(made.version, 3);
  assert.equal(load("set __proto__ to 5").__proto__, 5);
  // a call that fails deep inside leaves nothing behind: the next call starts from the bottom again
  const { outer } = load("to outer with n\n    return inner(n)\nend\nto inner with n\n    fail with n\nend");
  for (let i = 0; i < 2500; i++) assert.throws(() => outer(i), FolioError);
  assert.throws(() => made.check(7), (err) => err instanceof FolioError && err.value.problem === "bad" && err.value.value === 7);
});

// A "fails" warning on a line that never runs is still true (like `return 1 / 0` in a function nobody
// calls), so the rule for working programs is: no warned line actually runs. A program with a `try` can
// run a failing line and still finish, so those are left out.
const catches = (source) => /\btry\b/i.test(source);
test("the checker raises no false alarms on working programs", () => {
  for (const source of [...Object.values(examples), ...PROGRAMS.map(([source]) => source)]) {
    if (catches(source)) continue;
    const { lines } = trace(source);
    for (const p of check(source)) if (p.kind !== "unused") assert.ok(!lines.has(p.line), `${p.line}: ${p.message} in:\n${source}`);
  }
});

// The lines a program really runs (its LINE markers), and the mistake it stops at, if any. A program that
// stops itself (`stop the program with 2`) ran its lines and made no mistake.
function trace(source, files) {
  const lines = new Set();
  const machine = new Machine(compile(source, { debug: true, files }), () => {}, { maxSteps: 10_000 });
  try {
    while (machine.run({ pauseAtLines: true }) === "line") lines.add(machine.line);
  } catch (err) {
    if (err instanceof Ended) return { lines };
    if (!(err instanceof FolioError)) throw err;
    return { lines, error: err };
  }
  return { lines };
}

// Checking the checker against what really happens, on thousands of randomly broken programs: a line
// it says will fail never runs in a program that finishes; when a program does fail where it said, it
// said the same words; and a line it says never runs, never does. One known gap: the checker doesn't
// follow the order code runs in, so a name used before it's set fails with "no value yet" instead.
test("the checker's claims hold on randomly broken programs", () => {
  let seed = 7;
  const random = (n) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return Math.floor((seed / 2 ** 31) * n);
  };
  const pick = (list) => list[random(list.length)];
  const sources = [...Object.values(examples), ...PROGRAMS.map(([source]) => source), ...ERRORS.map(([source]) => source)];
  const mutations = [
    (s) => { const i = random(s.length); return s.slice(0, i) + s.slice(i + 1); },
    (s) => { const lines = s.split("\n"); lines.splice(random(lines.length), 0, pick(lines)); return lines.join("\n"); },
    (s) => { const words = s.match(/\w+|\S/g); return s.replace(pick(words), pick(words)); },
  ];
  let predicted = 0;
  for (let i = 0; i < 3000; i++) {
    let source = pick(sources);
    for (let n = random(4); n > 0; n--) source = pick(mutations)(source);
    const found = check(source);
    if (found.some((p) => p.kind === "error")) continue; // doesn't compile, so nothing ran
    const { lines, error } = trace(source);
    for (const p of found) {
      if (p.kind === "never runs") assert.ok(!lines.has(p.line), `line ${p.line} ran:\n${source}`);
      if (p.kind !== "fails") continue;
      if (error && error.line === p.line && error.col === p.col) {
        if (error.reason !== p.message) assert.match(error.reason, /has no value yet|there is no function called/, source);
        predicted++;
      }
      if (!error && !catches(source)) assert.ok(!lines.has(p.line), `said line ${p.line} fails, but it ran fine:\n${source}`);
    }
  }
  assert.ok(predicted > 100, `only ${predicted} runtime errors were predicted`); // the checker isn't silent either
});

// Everything one engine does with a program: what it said and drew, and the mistake it stopped at.
function outcome(source, engine) {
  const said = [];
  const drawn = [];
  try {
    run(source, (line) => said.push(line), { engine, maxSteps: 10_000, draw: (line) => drawn.push(line) });
    return { said, drawn };
  } catch (err) {
    if (!(err instanceof FolioError)) assert.fail(`the ${engine} crashed with ${err.stack}\non this program:\n${source}`);
    assert.ok(err.line >= 1 && err.line <= source.split("\n").length && err.col >= 1, `bad position ${err.line}:${err.col} in:\n${source}`);
    return { said, drawn, error: [err.message, err.col, err.trail] };
  }
}


// Fuzzing: thousands of randomly broken programs must only ever fail with a FolioError that points inside
// the code, never with a JavaScript crash, and the JIT and the WebAssembly engine must do exactly what the
// VM does with every one of them: same output, same drawing, same mistake at the same spot.
test("randomly broken programs fail cleanly, and all three engines agree on every one", () => {
  for (const source of brokenPrograms(42, 5000)) {
    const vm = outcome(source, "vm");
    assert.deepEqual(outcome(source, "jit"), vm, source);
    assert.deepEqual(outcome(source, "wasm"), vm, `wasm: ${source}`);
  }
});

// ---------- the compiler written in Folio ----------

const COMPILER = readFileSync(new URL("./compiler.folio", import.meta.url), "utf8");

// What a compiler makes of a program: its JavaScript and the spot each position in it points at, or the
// mistake it stops at.
function compiled(compiler, source) {
  try {
    const { source: js, ats } = compiler(source);
    return { js, ats: ats.map(({ line, col }) => [line, col]) };
  } catch (err) {
    if (!(err instanceof FolioError)) throw err;
    return { error: [err.message, err.col, err.incomplete] };
  }
}

test("the compiler written in Folio writes the JIT's JavaScript, byte for byte, and stops at the same mistakes", () => {
  const folio = folioCompiler(COMPILER);
  const deep = `say ${"(".repeat(3000)}1${")".repeat(3000)}`; // too deep for both
  for (const source of [...Object.values(examples), ...PROGRAMS.map(([s]) => s), ...ERRORS.map(([s]) => s), deep, COMPILER])
    assert.deepEqual(compiled(folio, source), compiled(compileToJs, source), source);
});

test("save, load, the clock and in order say the same on all three engines, and compile as the JIT compiles them", () => {
  const folio = folioCompiler(COMPILER);
  for (const [source, expected] of SAVING) {
    for (const engine of ENGINES) {
      let said = "";
      try {
        run(source, (line) => (said += `${line}\n`), { engine, disk: memoryDisk() });
      } catch (err) {
        if (!(err instanceof FolioError)) throw err;
        said += `${err.message}\n`;
      }
      assert.equal(said.replace(/\n$/, ""), expected, `${engine}: ${source}`);
    }
    assert.deepEqual(compiled(folio, source), compiled(compileToJs, source), source);
  }
});

// The one known difference: Folio sees text as whole characters, so it can't tell half of an emoji (a lone
// UTF-16 surrogate, which no file can hold) from a whole one. The fuzzer cuts emoji in half, so those are left out.
test("the compiler written in Folio matches the JIT on randomly broken programs", () => {
  const folio = folioCompiler(COMPILER);
  for (const source of brokenPrograms(1, 3000)) {
    if (/[\ud800-\udfff]/u.test(source)) continue;
    assert.deepEqual(compiled(folio, source), compiled(compileToJs, source), source);
  }
});

// Code nested deeper than a front end can read is the same mistake in every one (DESIGN §152): format() and
// the compilers written in Folio let the JavaScript stack running out escape, as a RangeError, before. And
// format() and check() take any broken program: a mistake, or the program tidied, never a JavaScript error.
test("code nested too deeply is the same mistake in every front end, and format and check take any broken program", () => {
  const frontEnds = { format, compile, compileToJs, compileToWasmBytes, "compiler.folio": folioCompiler(COMPILER),
    "folio.wasm": folioWasmCompiler(readFileSync(new URL("./folio.wasm", import.meta.url))) };
  const deep = {
    brackets: "say " + "(".repeat(5000) + "1" + ")".repeat(5000),
    lists: "say " + "list of ".repeat(5000) + "1",
    blocks: "if yes\n".repeat(5000),
    functions: Array.from({ length: 5000 }, (_, i) => `to f${i}\n`).join(""),
  };
  for (const [shape, source] of Object.entries(deep)) {
    assert.deepEqual(check(source), [{ line: 1, col: 1, kind: "error", message: "the code is nested too deeply" }], shape);
    for (const [name, frontEnd] of Object.entries(frontEnds)) {
      assert.throws(() => frontEnd(source), (err) => err instanceof FolioError && err.message === "line 1: the code is nested too deeply", `${name}: ${shape}`);
    }
  }
  for (const source of brokenPrograms(7, 3000)) {
    assert.ok(Array.isArray(check(source)), source);
    let tidy;
    try {
      tidy = format(source);
    } catch (err) {
      if (!(err instanceof FolioError)) throw err;
      continue;
    }
    assert.equal(format(tidy), tidy, source);
  }
});

// Bootstrapping: compiler.folio compiled by the JIT compiles itself; the compiler that makes compiles it
// again, and so on. Each one writes exactly the JIT's JavaScript, so the compiler has reached a fixed point.
test("the compiler written in Folio compiles itself, and what it makes does the same", () => {
  const js = compileToJs(COMPILER).source;
  let compiler = compileToJs;
  for (let stage = 1; stage <= 3; stage++) {
    compiler = folioCompiler(COMPILER, compiler);
    assert.equal(compiler(COMPILER).source, js, `stage ${stage}`);
  }
  const said = [];
  compiler(examples.Functions).run((line) => said.push(line), undefined, Infinity); // and what it compiles runs
  assert.deepEqual(said, ["Hello, Sam!", "fib(20) is 6765"]);
});

// ---------- the neural networks written in Folio ----------

// They make their own random numbers, so a run is the same every time: all three engines must say and draw
// exactly the same things, and each network must learn to put every dot on the right side. neural.folio
// (layers of lists, Adam) tells two spirals apart, and then dots it never saw; micrograd.folio (a record for
// every number) two moons.
const learns = (name) => {
  const network = readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
  const files = (file) => readFileSync(new URL(`./${file}`, import.meta.url), "utf8"); // math.folio
  const train = (engine) => {
    const said = [];
    const drawn = [];
    run(network, (line) => said.push(line), { engine, draw: (line) => drawn.push(line), files });
    return { said, drawn };
  };
  const jit = train("jit");
  assert.deepEqual(train("vm"), jit);
  assert.deepEqual(train("wasm"), jit);
  assert.deepEqual(check(network, { files }), []);
  return jit;
};

test("the neural network written in Folio learns two spirals, the same way on all three engines", () => {
  const { said, drawn } = learns("neural.folio");
  assert.equal(said[0], "A network with 2 inputs, two layers of 16 neurons and 1 output: 337 numbers to learn.");
  assert.equal(said[1], "step 1: loss 1.132, 48% right");
  assert.deepEqual(said.slice(-2), ["after 150 steps: 100% of the 200 dots are on the right side", "and 100% of 200 new dots it had never seen"]);
  const words = drawn.filter((d) => d.shape === "text").map((d) => d.text); // six pictures, each with its words, and the chart's
  assert.deepEqual(words.map((w) => w.split(":")[0]), ["before", "step 20", "step 45", "step 70", "step 100", "step 150", "how wrong it is (the loss), step by step"]);
  assert.equal(words[5], "step 150: 100% right");
  assert.equal(drawn.filter((d) => d.shape === "circle").length, 6 * 200); // every dot, in every picture
});

test("the network of numbers that remember how they were made learns, the same way on all three engines", () => {
  const { said } = learns("micrograd.folio");
  assert.equal(said[1], "step 1: loss 1.173, 50% right");
  assert.equal(said.at(-1), "after 60 steps: 100% of the dots are on the right side");
});

// ---------- the WebAssembly encoder ----------

test("the WebAssembly encoder writes numbers as the spec does, and modules that validate", async () => {
  const { uleb, sleb, Module } = await import("./wasm-binary.js");
  assert.deepEqual(uleb(624485), [0xe5, 0x8e, 0x26]); // the examples from the LEB128 article the spec points to
  assert.deepEqual(sleb(-123456), [0xc0, 0xbb, 0x78]);
  assert.deepEqual([sleb(63), sleb(64), sleb(-64), sleb(-65)], [[0x3f], [0xc0, 0x00], [0x40], [0xbf, 0x7f]]);
  const m = new Module();
  const f = m.func("answer", [], ["i32"]);
  f.code.emit("i32.const", 42);
  m.export("answer", f.index);
  const { instance } = await WebAssembly.instantiate(m.encode());
  assert.equal(instance.exports.answer(), 42);
  assert.throws(() => f.code.emit("local.get", undefined), /needs indices/);
  for (const source of Object.values(examples)) assert.ok(WebAssembly.validate(compileToWasm(source).bytes));
});

// ---------- ask ----------

// A question goes to whoever can answer, as text, and the answer comes back as text. Running the program
// again on the VM (after deep recursion here) must reuse the answers already given, not ask twice.
test("ask gets answers, on all three engines, and a hand-over to the VM doesn't ask again", () => {
  const source = 'set a to ask "first?"\nto down with n\n    if n is 0\n        return 0\n    end\n    return 1 + down(n - 1)\nend\nsay a " " down(5000)\nsay ask "second " + a + "?"';
  for (const engine of ENGINES) {
    const asked = [];
    const replies = ["x", "y"];
    assert.equal(output(source, { engine, ask: (question) => (asked.push(question), replies.shift()) }), "x 5000\ny", engine);
    assert.deepEqual(asked, ["first?", "second x?"], engine);
  }
  const { said } = timeline('say ask "name?"\nsay "bye"', { answers: ["Sam"] });
  assert.deepEqual(said, ["name? Sam", "Sam", "bye"]); // the debugger replays the answers it was given
  assert.equal(error('say ask "x"', { ask: () => null }).message, "line 1: there was no answer to this question: the input ended");
});

// ---------- use ----------

// `use "x.folio"` puts another file's code in the program, once; a mistake in it names that file. The
// compiler written in Folio reads files the same way, and still writes the JIT's JavaScript.
test("use reads other files once, on all three engines, and mistakes in them say which file", () => {
  const files = {
    "shapes.folio": "to square with n\n    return n * n\nend\nset unit to 1",
    "twice.folio": 'use "shapes.folio"\nsay "twice"',
    "bad.folio": "say 1 +",
    "loop.folio": 'use "loop2.folio"',
    "loop2.folio": 'use "loop.folio"',
    "boom.folio": "to boom\n    say 1 / 0\nend",
  };
  const reading = { files: (name) => files[name] };
  const program = 'use "shapes.folio"\nuse "twice.folio"\nsay square(4) + unit';
  const mistakes = [
    ['use "nope.folio"', "line 1: there is no file called 'nope.folio'", undefined],
    ['use "bad.folio"', "bad.folio, line 1: expected a value but found the end of the code", "bad.folio"],
    ['use "loop.folio"', "loop2.folio, line 1: 'loop.folio' is already being read, so it can't be used here: files can't use each other in a circle", "loop2.folio"],
    ['if yes\n    use "shapes.folio"\nend', "line 2: 'use' only works at the top level of a program", undefined],
    ['use "boom.folio"\nboom', "boom.folio, line 2: can't divide by zero", "boom.folio"],
    ["use shapes", 'line 1: expected a file name in quotes, like "shapes.folio" but found \'shapes\'', undefined],
  ];
  for (const engine of ENGINES) {
    assert.equal(output(program, { engine, ...reading }), "twice\n17", engine);
    for (const [source, message, file] of mistakes) {
      const err = error(source, { engine, ...reading });
      assert.equal(err.message, message, `${engine}: ${source}`);
      assert.equal(err.file, file);
    }
  }
  files["warns.folio"] = "say 1 / 0";
  assert.deepEqual(check('use "warns.folio"\nsay "a" * 2', reading).map((p) => [p.file, p.line, p.message]),
    [["warns.folio", 1, "can't divide by zero"], [undefined, 2, "can't use '*' on text and a number"]]);
  const folio = folioCompiler(COMPILER);
  for (const source of [program, ...mistakes.map(([source]) => source)]) {
    assert.deepEqual(compiled((s) => folio(s, files), source), compiled((s) => compileToJs(s, reading), source), source);
  }
});

// ---------- reading handwriting ----------

const here = (name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");

// Digits drawn differently from the shapes it learned from (other proportions, another start, a sloppy 8),
// and smaller, off to one side, as the drawing pad would send them.
const DRAWN = {
  0: ["70,52 66,25 45,14 24,25 20,52 26,80 45,90 64,80 70,52 68,40"],
  1: ["40,22 50,10 48,90"],
  2: ["25,30 35,15 55,12 70,22 68,40 30,85 75,85"],
  3: ["25,15 55,10 68,25 50,45 70,60 65,85 35,90 22,80"],
  4: ["55,10 20,60 80,60", "60,35 58,95"],
  5: ["70,12 35,12 32,45 55,42 70,58 62,85 30,85"],
  6: ["65,12 35,40 30,75 45,90 65,80 62,60 40,58 32,70"],
  7: ["20,15 80,15 45,90"],
  8: ["55,15 35,20 38,40 60,55 65,75 50,90 30,80 35,60 60,42 62,25 55,15"],
  9: ["65,35 50,15 30,25 35,45 60,42 65,30 62,90"],
};
const small = (stroke) => stroke.split(" ").map((p) => p.split(",").map(Number)).map(([x, y]) => `${Math.round(x * 0.6 + 25)},${Math.round(y * 0.6 + 15)}`).join(" ");

test("the network written in Folio reads digits drawn on the pad, on all three engines", () => {
  let first;
  for (const engine of ENGINES) {
    const answers = Object.values(DRAWN).map((strokes) => strokes.map(small).join(";"));
    const said = [];
    const drawn = [];
    try {
      run(here("handwriting.folio"), (line) => said.push(line), { engine, files: here, draw: (d) => drawn.push(d), ask: () => answers.shift() ?? null });
    } catch (err) {
      assert.match(err.message, /the input ended/); // it asks for another until the answers run out
    }
    assert.deepEqual(said.map((line) => line.match(/it's an? (\d)/)?.[1]), Object.keys(DRAWN), engine);
    // what it shows of the last one, the 9: the picture it saw, a bar for each digit with the 9's the tallest
    // and in orange, and the digits beneath them
    const shown = drawn.slice(drawn.findLastIndex((d) => d.clear) + 1);
    assert.equal(drawn.filter((d) => d.clear).length, 10, engine); // each drawing takes the place of the one before
    const bars = shown.filter((d) => d.shape === "box" && d.width === 18);
    assert.equal(bars.length, 10, engine);
    assert.equal(bars.indexOf(bars.reduce((a, b) => (b.height > a.height ? b : a))), 9, engine);
    assert.deepEqual(bars.map((b) => b.color === "#e8590c"), [false, false, false, false, false, false, false, false, false, true], engine);
    assert.deepEqual(shown.filter((d) => d.shape === "text" && d.size === 16).map((d) => d.text), ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"], engine);
    assert.ok(shown.filter((d) => d.shape === "box" && d.width === 12).length > 30, engine); // the pixels with ink
    assert.deepEqual({ said, drawn }, (first ??= { said, drawn }), engine);
  }
  for (const name of ["handwriting.folio", "digits-train.folio", "neural.folio", "micrograd.folio"]) assert.deepEqual(check(here(name), { files: here }), [], name);
  // without anywhere to draw, as in a terminal, it still reads
  const said = [];
  const answers = [DRAWN[7].map(small).join(";")];
  assert.throws(() => run(here("handwriting.folio"), (line) => said.push(line), { files: here, ask: () => answers.shift() ?? null }), /the input ended/);
  assert.match(said[0], /^I think it's a 7 \(\d+% sure/);
});

// The real training takes minutes; a tiny one checks that it learns something and writes a model Folio can read:
// 8 patterns of 5 by 5, 32 neurons that each see 288 numbers, and the ten answers.
test("digits-train.folio writes the model as Folio", () => {
  const source = here("digits-train.folio").replace(/set lessons to \d+/, "set lessons to 300");
  assert.notEqual(source, here("digits-train.folio"));
  const said = [];
  run(source, (line) => said.push(line), { engine: "wasm", files: here });
  assert.equal(said.length, 1 + 10 + 7);
  assert.match(said[1], /^# after 30 drawings: \d+% of the last 30 right, before learning from each$/);
  const right = said.slice(1, 11).map((line) => Number(line.match(/: (\d+)%/)[1]));
  assert.ok(right.slice(-3).reduce((a, b) => a + b) > right.slice(0, 3).reduce((a, b) => a + b), right.join(" ")); // it learns
  const model = said.join("\n");
  const sizes = 'say length of pattern_weights of model " " length of pattern_bias of model " " length of hidden_weights of model " " length of hidden_bias of model " " length of output_weights of model " " length of output_bias of model';
  assert.ok(compileToJs(`${model}\n${sizes}`));
  const out = [];
  run(`${model}\n${sizes}`, (line) => out.push(line));
  assert.deepEqual(out, ["200 8 9216 32 320 10"]);
  // the model in the repo is one it wrote
  const kept = here("digits-model.folio").trimEnd().split("\n");
  const lessons = Number(here("digits-train.folio").match(/set lessons to (\d+)/)[1]);
  assert.equal(kept[0], said[0]);
  assert.match(kept[10], new RegExp(`^# after ${lessons} drawings: 9\\d% of the last ${lessons / 10} right, before learning from each$`));
  assert.deepEqual(kept.slice(11).map((line) => line.split(" to ")[0]), said.slice(11).map((line) => line.split(" to ")[0]));
});

// ---------- try ----------

// A loop that never ends must still stop: running past maxSteps isn't a mistake a `try` catches. And the
// checker doesn't warn about a mistake inside a `try`, which is there to catch it.
test("try can't catch running out of steps, and the checker trusts it", () => {
  const forever = 'repeat while yes\n    try\n        set x to 1\n    if it fails\n        say "caught"\n    end\nend';
  for (const engine of ENGINES) assert.equal(error(forever, { engine, maxSteps: 100 }).message, "line 1: stopped after 100 steps (is there a loop that never ends?)", engine);
  assert.deepEqual(problems('try\n    say 1 / 0\nif it fails\n    say "zero"\nend'), []);
  assert.deepEqual(problems('try\n    say 1\nif it fails with e\n    say 1 / 0\nend'), ["4:11 fails: can't divide by zero"]);
});

// The WebAssembly engine adds, takes away and compares two small whole numbers itself, and a comparison an `if`
// or `while` tests is a yes or no with no box (DESIGN §174): at the edges of what an i31 holds, for what comes
// out as 0 or 1 (boxes of their own), for yes and no beside numbers, for text, and for mistakes, every engine
// says the same
test("small whole numbers added and compared in place say what every engine says", () => {
  const source = `to show with a, b
    set a to a - 0 # worked out, so an i31 where it's small and whole, as numbers written in a list aren't
    set b to b - 0
    say a + 1
    say a - 1
    say 1 - a
    say a + 1073741823
    say a - 1073741823
    say a is 2
    say a is less than 7
    say 7 is at most a
    say a + b
    say a - b
    say b - a
    say a is b
    say a is less than b
    say a is at least b
    if a is greater than b
        say "greater"
    end
end
for each pair in list of (list of 5, 3), (list of 1073741823, 1), (list of -1073741824, 1), (list of 1073741823, -1073741824), (list of 2, 1), (list of 3, 2), (list of 1, 1), (list of 0, 1), (list of -5, 7), (list of 2.5, 3), (list of 7, 7)
    show(item 1 of pair, item 2 of pair)
end
set big to 1073741823
say big + 1
say big + 0
say 1073741824 - 1
say 2 - 1
say 5 - 5
say -3 + 4
set flag to yes
say flag is 1
say flag is yes
say no is 0
say 1 is 1
say "a" + 2
say 2 + "a"
set i to 0
repeat while i is less than 5
    set i to i + 1
end
say i
for each probe in list of "yes and 2", "text and 2", "nothing and 2"
    try
        if probe is "yes and 2"
            say yes + 2
        else if probe is "text and 2"
            say "x" is less than 2
        else
            say nothing - 2
        end
    if it fails with why
        say why
    end
end`;
  const said = {};
  for (const engine of ENGINES) {
    const out = [];
    try {
      run(source, (line) => out.push(line), { engine });
    } catch (err) {
      if (!(err instanceof FolioError)) throw err;
      out.push(`mistake: ${err.message}`);
    }
    said[engine] = out;
  }
  assert.ok(!said.vm.some((line) => line.startsWith("mistake:")), said.vm.join(" | ")); // the program runs to its end
  for (const engine of ENGINES) assert.deepEqual(said[engine], said.vm, engine);
});

// The WebAssembly engine runs each loop at the program's top level in a function of its own, 65,536 rounds to a
// call, the top level's variables handed over in globals (DESIGN §173): what a loop changes is there after it,
// across its calls, when it stops, and when a mistake leaves it for a `try` around it, and every engine says
// the same and stops at the same step
test("a loop at the top level, run a call at a time, leaves its variables as every engine has them", () => {
  const programs = [
    `set total to 0
set words to ""
set kept to empty list
for each i from 1 to 200000
    add i to total
    if i is divisible by 50000
        set words to words + i + " "
        add i to kept
    end
end
say total
say words
say kept`,
    `set rounds to 0
set total to 0.5
try
    for each i from 1 to 150000
        add 1 to rounds
        set total to total + i / 3
        if i is 140001
            set total to total / (i - i)
        end
    end
if it fails with why
    say "caught: " + why
end
say rounds
say total`,
    `set rounds to 0
try
    repeat 100000 times
        add 1 to rounds
        if rounds is 99999
            add 1 to later
        end
    end
    set later to 5
if it fails with why
    say why
end
say rounds`,
    `set found to 0
set made to empty list
for each i from 1 to 1000000
    for each j from 1 to 3
        add 1 to found
    end
    if i is 70000
        to seen with x
            return x + i
        end
        add seen to made
        stop
    end
end
say found
say (item 1 of made)(5)`,
    `set n to 0
set xs to empty list
repeat while n is less than 80000
    add n * 2 to xs
    add 1 to n
end
set total to 0
for each x in xs
    try
        if x is 100
            fail with "skip"
        end
        add x to total
    if it fails
        add 1 to total
    end
end
say n
say total
say length of xs`,
  ];
  for (const source of programs) {
    for (const maxSteps of [Infinity, 30_007, 250_001]) {
      const seen = {};
      for (const engine of ENGINES) {
        const said = [];
        let stopped = null;
        try {
          run(source, (line) => said.push(line), { engine, maxSteps });
        } catch (err) {
          if (!(err instanceof FolioError)) throw err;
          stopped = err.message;
        }
        seen[engine] = { said, stopped };
      }
      if (maxSteps === Infinity) assert.equal(seen.vm.stopped, null, source); // with no limit, each runs to its end
      for (const engine of ENGINES) assert.deepEqual(seen[engine], seen.vm, `${engine}, ${maxSteps} steps: ${source}`);
    }
  }
});

// The WebAssembly engine makes a mistake checked for in a loop (a name with no value yet, a division by 0) at
// the function's end, past the loop (DESIGN §172): a `try` further out that catches it, and goes on, still
// counts the steps every engine counts, so a step limit stops each at the same place
test("a mistake in a loop, caught further out, leaves the steps where every engine has them", () => {
  const source = `to sum_to with n
    set total to 0
    for each i from 1 to n
        if i is 7
            set total to total / 0
        end
        add i to total
    end
    return total
end
to check with n
    for each i from 1 to n
        if i is 5
            add i to never
        end
    end
end
set caught to 0
for each round from 1 to 300
    try
        say sum_to(round - (round / 3 rounded down) * 3 + 5)
    if it fails with why
        add 1 to caught
    end
    try
        check(round - (round / 2 rounded down) * 2 + 4)
    if it fails
        add 1 to caught
    end
end
say caught`;
  for (const maxSteps of [500, 2_003, 7_777, 50_000]) {
    const seen = {};
    for (const engine of ENGINES) {
      const said = [];
      let stopped = null;
      try {
        run(source, (line) => said.push(line), { engine, maxSteps });
      } catch (err) {
        if (!(err instanceof FolioError)) throw err;
        stopped = err.message;
      }
      seen[engine] = { said: said.length, last: said.at(-1), stopped };
    }
    for (const engine of ENGINES) assert.deepEqual(seen[engine], seen.vm, `${engine}, ${maxSteps} steps`);
  }
});

// ---------- files and arguments ----------

// Files in memory that keep a log of what was done to them.
function loggedDisk(start) {
  const disk = memoryDisk(start);
  const { read, write } = disk;
  disk.log = [];
  disk.read = (name, asBytes) => (disk.log.push(`read ${name}`), read(name, asBytes));
  disk.write = (name, data) => (disk.log.push(`write ${name}`), write(name, data));
  return disk;
}

test("tables: read table, for each ... where, total of, average of, largest of, and charts, on all three engines", () => {
  const source = [
    'set sales to read table "sales.csv"',
    "say length of sales \" rows: \" item 1 of sales",
    "for each row in sales where price of row is not nothing and price of row is greater than 1.6",
    "    say name of row",
    "end",
    "say total of price in sales \" \" average of price in sales \" \" largest of qty in sales \" \" smallest of name in sales",
    "say total of (list of 5 km, 300 m) \" \" average of (list of 1 hour, 30 minutes)",
    "draw chart of price in sales",
  ].join("\n");
  const csv = 'Name,Price,Qty\nApple,1.5,10\nPear,2,3\n"Big, red melon",12.25,1\nKiwi,,\n';
  const drawings = [];
  for (const engine of ENGINES) {
    const drawn = [];
    const said = output(source, { engine, disk: memoryDisk({ "sales.csv": csv }), draw: (d) => drawn.push(d) });
    assert.equal(said, [
      '4 rows: (record with name "Apple", price 1.5, qty 10)',
      "Pear",
      "Big, red melon",
      "15.75 5.25 10 Apple",
      "5.3 km 0.75 hours",
    ].join("\n"), engine);
    drawings.push(drawn);
  }
  assert.deepEqual(drawings[0].slice(0, 3), [
    { shape: "box", x: 0, y: 0, width: 30, height: 24.49, color: "#4f8ff7" },
    { shape: "text", text: "1.5", x: 0, y: 28.49, size: 12, color: "#4f8ff7" },
    { shape: "text", text: "1", x: 0, y: -18, size: 12, color: "#4f8ff7" },
  ]);
  assert.equal(drawings[0].length, 10); // three bars with their values and labels, and Kiwi's label alone
  assert.deepEqual(drawings[1], drawings[0]);
  assert.deepEqual(drawings[2], drawings[0]);
});

test("programs read and write files, and get their arguments, on all three engines", () => {
  const source = [
    'write "one\\ntwo" to "notes.txt"',
    'set lines to split read "notes.txt" by "\\n"',
    'say length of lines " lines, the last is " item 2 of lines',
    'set data to read bytes "photo.bin"',
    "set byte 1 of data to 255",
    'write data to "copy.bin"',
    'say read bytes "copy.bin"',
    'say read bytes "photo.bin"',
    "try",
    '    say read "missing.txt"',
    "if it fails with why",
    "    say why",
    "end",
    "for each a in arguments",
    '    say "argument: " a',
    "end",
  ].join("\n");
  for (const engine of ENGINES) {
    const disk = loggedDisk({ "photo.bin": new Uint8Array([1, 2, 3]) });
    const said = output(source, { engine, disk, args: ["-v", "x.txt"] });
    assert.equal(said, "2 lines, the last is two\n(3 bytes: 255, 2, 3)\n(3 bytes: 1, 2, 3)\nthere is no file called 'missing.txt'\nargument: -v\nargument: x.txt", engine);
    assert.equal(disk.files.get("notes.txt"), "one\ntwo", engine);
  }
});

// The JIT and the WebAssembly engine hand a program that goes too deep to the VM, which runs it again from
// the start: it must read what the first run read, and not write again what the first run wrote.
test("a hand-over to the VM reads the same files and writes nothing twice", () => {
  const source = [
    'set n to number of read "count.txt"',
    'write n + 1 to "count.txt"',
    'say "count was " n',
    "to deep with k",
    "    if k is 0",
    "        return 0",
    "    end",
    "    return deep(k - 1)",
    "end",
    "say deep(3000)",
    'say read "count.txt"',
  ].join("\n");
  for (const engine of ENGINES) {
    const disk = loggedDisk({ "count.txt": "41" });
    assert.equal(output(source, { engine, disk }), "count was 41\n0\n42", engine);
    assert.deepEqual(disk.log, ["read count.txt", "write count.txt", "read count.txt"], engine);
  }
});

// ---------- modules ----------

// The file's names become shapes's sides and so on, so they can't clash with the program's; a file used as
// two names is two separate copies; and inside the file, a function's inputs and its own functions still
// hide the file's names, as they would anywhere. The file keeps its own top level: a variable only its
// functions set is theirs, never the program's, and a name the file doesn't make isn't the program's either.
test("use ... as keeps a file's names apart, on all three engines and in the compiler written in Folio", () => {
  const files = {
    "shapes.folio": 'set sides to 4\nto area with w, h\n    return w * h\nend\nto describe\n    return "a shape with " + sides + " sides"\nend',
    "counter.folio": "set count to 0\nto bump\n    add 1 to count\n    return count\nend",
    "hide.folio": 'set n to 10\nset helper to 1\nto plus_one with n\n    return n + 1\nend\nto grow\n    set n to n + 5\n    return n\nend\nto own_helper\n    to helper\n        return "inner"\n    end\n    return helper()\nend',
    "isolate.folio": 'to tally with things\n    set total to 0\n    for each k in things\n        add k to total\n    end\n    return total\nend\nto first_word with text\n    set found to item 1 of (split text by " ")\n    return found\nend\nset found to "top"',
    "leak.folio": 'to greet\n    return "hi " + who\nend',
  };
  const reading = { files: (name) => files[name] };
  const program = [
    'use "shapes.folio" as shapes',
    'use "counter.folio" as a',
    'use "counter.folio" as b',
    'use "hide.folio" as h',
    "set sides to 3",
    'say shapes\'s sides " " sides',
    "say shapes's area(2, 3)",
    "say shapes's describe()",
    'say a\'s bump() " " a\'s bump() " " b\'s bump()',
    "a's bump",
    "say a's count",
    'say h\'s plus_one(1) " " h\'s grow() " " h\'s n',
    'say h\'s own_helper() " " h\'s helper',
    "set total to 100",
    'set k to "mine"',
    'use "isolate.folio" as iso',
    'use "isolate.folio" as again',
    'say iso\'s tally((list of 1, 2, 3)) " " again\'s tally((list of 4)) " " total " " k',
    'say iso\'s first_word("hello there") " " iso\'s found " " again\'s found',
  ].join("\n");
  const mistakes = [
    ['use "shapes.folio" as shapes\nsay shapes\'s sids', "line 2: 'shapes' has nothing called 'sids'. Did you mean 'shapes's sides'?"],
    ['use "shapes.folio" as shapes\nshapes\'s nope(1)', "line 2: 'shapes' has nothing called 'nope'"],
    ["say x's y", "line 1: 'x' has no value yet (give it one with 'set x to ...')"],
    ['use "shapes.folio" as list', "line 1: 'list' is a Folio word, so it can't be used as a name for the file"],
    ['use "shapes.folio" as shapes\nsay shapes\'s 5', "line 2: expected a name but found '5'"],
    ['set who to "Sam"\nuse "leak.folio" as leak\nsay leak\'s greet()', "leak.folio, line 2: 'leak' has nothing called 'who'"],
  ];
  for (const engine of ENGINES) {
    assert.equal(output(program, { engine, ...reading }), "4 3\n6\na shape with 4 sides\n1 2 1\n3\n2 15 15\ninner 1\n6 4 100 mine\nhello top top", engine);
    for (const [source, message] of mistakes) assert.equal(error(source, { engine, ...reading }).message, message, `${engine}: ${source}`);
  }
  assert.deepEqual(check(program, reading), []);
  const folio = folioCompiler(COMPILER);
  for (const source of [program, ...mistakes.map(([source]) => source)]) {
    assert.deepEqual(compiled((s) => folio(s, files), source), compiled((s) => compileToJs(s, reading), source), source);
  }
});

test("a file uses files from its own folder, and use the package finds packages/<name>/<name>.folio, on all three engines and in the compiler written in Folio", () => {
  const files = {
    "packages/greet/greet.folio": 'use "words.folio" as words\nto hello with n\n    return words\'s hi + ", " + n\nend',
    "packages/greet/words.folio": 'set hi to "Hello"',
    "packages/shout/shout.folio": 'use the package "greet" as greet\nto shout with n\n    return uppercase of greet\'s hello(n)\nend',
    "lib/a.folio": 'use "b.folio"\nset a_value to b_value + 1',
    "lib/b.folio": "set b_value to 41",
    "b.folio": "set b_value to 0", // the program's own folder's, which lib/a.folio doesn't mean
  };
  const reading = { files: (name) => files[name] };
  const programs = [
    ['use the package "greet" as greet\nuse "lib/a.folio"\nsay greet\'s hello("Sam") " " a_value', "Hello, Sam 42"],
    ['use the package "shout" as shout\nsay shout\'s shout("Bo")', "HELLO, BO"],
    ['use the package "greet"\nsay hello("Ana")', "Hello, Ana"],
  ];
  const mistakes = [
    ['use the package "no/pe"', "line 1: 'no/pe' isn't a package's name: letters, digits, '-', '_' and '.' make one"],
    ['use the package "missing" as m', "line 1: there is no file called 'packages/missing/missing.folio'"],
    ["use the package\nsay 1", "line 2: expected a package's name in quotes, like \"json\" but found 'say'"],
    ['use "lib/nope.folio"', "line 1: there is no file called 'lib/nope.folio'"],
  ];
  for (const engine of ENGINES) {
    for (const [source, want] of programs) assert.equal(output(source, { engine, ...reading }), want, `${engine}: ${source}`);
    for (const [source, message] of mistakes) assert.equal(error(source, { engine, ...reading }).message, message, `${engine}: ${source}`);
  }
  const folio = folioCompiler(COMPILER);
  for (const source of [...programs, ...mistakes].map(([source]) => source)) {
    assert.deepEqual(compiled((s) => folio(s, files), source), compiled((s) => compileToJs(s, reading), source), source);
  }
});

// Folio was Moth, and its files were .moth: a program from then still runs. `use "x.moth"` reads x.moth if
// there is one, and x.folio if there's only that, on all three engines and in the compiler written in Folio
// (DESIGN §150).
test("a .moth file a program uses is its .folio file if it's been renamed, on all three engines and in the compiler written in Folio", () => {
  const files = {
    "math.folio": "to twice with n\n    return n * 2\nend",
    "old.moth": 'set old_value to "still a .moth file"',
    "lib/a.folio": 'use "b.moth"\nset a_value to b_value + 1',
    "lib/b.folio": "set b_value to 41",
  };
  const reading = { files: (name) => files[name] };
  const programs = [
    ['use "math.moth"\nsay twice(21)', "42"],
    ['use "old.moth"\nsay old_value', "still a .moth file"],
    ['use "lib/a.folio"\nuse "math.moth" as m\nsay m\'s twice(a_value)', "84"],
  ];
  const mistakes = [['use "nope.moth"', "line 1: there is no file called 'nope.moth'"]];
  for (const engine of ENGINES) {
    for (const [source, want] of programs) assert.equal(output(source, { engine, ...reading }), want, `${engine}: ${source}`);
    for (const [source, message] of mistakes) assert.equal(error(source, { engine, ...reading }).message, message, `${engine}: ${source}`);
  }
  const folio = folioCompiler(COMPILER);
  for (const source of [...programs, ...mistakes].map(([source]) => source)) {
    assert.deepEqual(compiled((s) => folio(s, files), source), compiled((s) => compileToJs(s, reading), source), source);
  }
});

// ---------- error trails ----------

// Each engine keeps track of the calls in progress its own way (the VM's frames, the JIT's arrays, an array
// inside the WebAssembly module), and all three must give the same trail. The fuzzer compares them too.
test("a mistake inside functions shows the calls that led to it, the same on all three engines", () => {
  const files = { "lib.folio": "to boom\n    say 1 / 0\nend\nto go\n    boom()\nend" };
  const cases = [
    [[
      "to average with numbers",
      "    set total to 0",
      "    for each n in numbers",
      "        add n to total",
      "    end",
      "    return total / length of numbers",
      "end",
      "to report with groups",
      "    for each g in groups",
      '        say "average: " average(g)',
      "    end",
      "end",
      "report(list of (list of 1, 2), empty list)",
    ], [["average", 10, 1], ["report", 13, 1]], "  in 'average', called from line 10\n  in 'report', called from line 13"],
    [["to countdown with n", "    if n is 0", "        say 1 / 0", "    end", "    countdown(n - 1)", "end", "countdown(3)"],
      [["countdown", 5, 3], ["countdown", 7, 1]], "  in 'countdown', called from line 5 (3 times)\n  in 'countdown', called from line 7"],
    [["to countdown with n", "    if n is 0", "        say 1 / 0", "    end", "    countdown(n - 1)", "end", "countdown(5000)"], // handed to the VM
      [["countdown", 5, 5000], ["countdown", 7, 1]], "  in 'countdown', called from line 5 (5,000 times)\n  in 'countdown', called from line 7"],
    [['use "lib.folio" as lib', "lib's go()"],
      [["lib's boom", 5, 1], ["lib's go", 2, 1]], "  in 'lib's boom', called from lib.folio, line 5\n  in 'lib's go', called from line 2"],
    [["to safe", "    try", "        say 1 / 0", "    if it fails", "        say 2", "    end", "end", "safe()", "say 1 / 0"], [], ""],
    [["to spin", "    repeat while yes", "    end", "end", "spin()"], [["spin", 5, 1]], "  in 'spin', called from line 5"],
  ];
  for (const [lines, expected, shown] of cases) {
    const source = lines.join("\n");
    const vm = error(source, { engine: "vm", files: (name) => files[name], maxSteps: 100_000 });
    assert.deepEqual(vm.trail.map(({ name, line, times }) => [name, line, times]), expected, source);
    assert.equal(describeTrail(vm.trail), shown, source);
    for (const engine of ["jit", "wasm"]) assert.deepEqual(error(source, { engine, files: (name) => files[name], maxSteps: 100_000 }).trail, vm.trail, `${engine}: ${source}`);
  }
  const deep = error("to dive with n\n    dive(n + 1)\nend\ndive(1)", { engine: "vm" }); // the VM's own limit
  assert.equal(deep.reason, "too much recursion: a function kept calling itself");
  assert.equal(describeTrail(deep.trail), "  in 'dive', called from line 2 (99,999 times)\n  in 'dive', called from line 4");
});

// ---------- fast paths ----------

// WebAssembly does bytes, bits and dictionary lookups itself where it can, and hands everything else to the
// shared code. Right at the edges of what it does itself, all three engines must still agree.
test("WebAssembly's fast paths for bytes, bits and dictionaries agree with the other engines at their edges", () => {
  const programs = [];
  const pairs = [[0, 0], [5, 3], [2147483647, 1], [2147483648, 1], [2147483647, 2147483647], [4294967295, 65535],
    [9007199254740991, 255], [9007199254740992, 1], [1.5, 1], [-1, 1], ['"a"', 1], ["yes", 1]];
  for (const [a, b] of pairs) for (const op of ["bit and", "bit or", "bit xor"]) programs.push(`say ${a} ${op} ${b}\nsay ${b} ${op} ${a}`);
  const shifts = [[1, 0], [1, 21], [1, 22], [3, 21], [2147483647, 21], [2147483647, 22], [1, 52], [1, 53], [0, 5000],
    [5, 31], [5, 32], [2147483647, 31], [4294967296, 1], [1, -1], [1, 0.5], ['"a"', 1]];
  for (const [x, n] of shifts) for (const way of ["left", "right"]) programs.push(`say shift ${x} ${way} by ${n}`);
  for (const v of ["0", "255", "256", "-1", "0.5", "-0", "yes", '"a"', "nothing", "list of 1"]) programs.push(`set b to 3 bytes\nset byte 2 of b to ${v}\nsay b`);
  for (const i of ["0", "1", "3", "4", "1.5", '"a"', "-0"]) {
    programs.push(`set b to (list of 7, 8, 9) as bytes\nsay byte ${i} of b`);
    programs.push(`set b to (list of 7, 8, 9) as bytes\nset byte ${i} of b to 1\nsay b`);
  }
  for (const n of ["0", "5", "-1", "1.5", '"a"']) programs.push(`set b to ${n} bytes\nsay length of b`);
  programs.push("set b to 3 bytes\nsay length of b\nfor each x in b\n    say x\nend\nsay b is 3 bytes\nsay 0 is in b\nsay 1 is in b\nsay b is (list of 0, 0, 0) as bytes\nsay b is list of 0, 0, 0");
  for (const key of ["1", "-0", "0", "1.5", '"1"', '""', "yes", "list of 1", "nothing", "3 bytes"]) {
    programs.push(`set d to empty dictionary\nset item ${key} of d to "v"\nsay d\nsay item ${key} of d\nsay ${key} is in d`);
    programs.push(`set d to dictionary where 1 is "one", "1" is "text one"\nsay ${key} is in d\nsay item ${key} of d`);
  }
  programs.push('set d to dictionary where 0 is "zero"\nsay item -0 of d\nsay -0 is in d\nsay "0" is in d');
  programs.push('set d to dictionary where "a" is yes, "b" is nothing, "c" is list of 1\nsay item "a" of d " " item "b" of d " " item "c" of d\nset l to item "c" of d\nadd 2 to l\nsay d\nsay item "a" of d is yes');
  programs.push('set d to dictionary where "a" is 1\nset item "a" of d to item "a" of d + 1\nsay d\nsay item "b" of d');
  for (const source of programs) {
    const vm = outcome(source, "vm");
    assert.deepEqual(outcome(source, "jit"), vm, `jit: ${source}`);
    assert.deepEqual(outcome(source, "wasm"), vm, `wasm: ${source}`);
  }
});

// ---------- tests written in Folio: test() ----------

// Each test_ function runs on its own, in a fresh run of the file: test_two doesn't see what test_one did.
test("test() runs each test_ function on its own, and says why one failed, on all three engines", () => {
  const source = [
    "set count to 0",
    "to average with numbers",
    "    return 10 / length of numbers",
    "end",
    "to test_one",
    "    add 1 to count",
    "    expect count is 1",
    "end",
    "to test_two",
    "    add 1 to count",
    '    say "count is " count',
    "    expect count is 2",
    "end",
    "to test_three",
    "    expect average(empty list) is 1",
    "end",
    "to helper",
    "    expect 1 is 2",
    "end",
  ].join("\n");
  for (const engine of ENGINES) {
    const results = testFolio(source, { engine });
    assert.deepEqual(results.map((r) => [r.name, r.said, r.error?.message]), [
      ["test_one", [], undefined],
      ["test_two", ["count is 1"], "line 12: expected 1 to be 2"],
      ["test_three", [], "line 3: can't divide by zero"],
    ], engine);
    assert.deepEqual(results[2].error.trail.map((t) => [t.name, t.line]), [["average", 15]], engine); // not the call that started it
    assert.deepEqual(results[1].error.trail, [], engine);
  }
  const [whole] = testFolio("say 1\nexpect 1 is 2"); // no tests: the file is one
  assert.deepEqual([whole.name, whole.said, whole.error.message], [null, ["1"], "line 2: expected 1 to be 2"]);
  assert.throws(() => testFolio("to test_a\n    say 1"), /'to' from line 1 is missing its 'end'/);
});

// ---------- the error output, and the number a program ends with ----------

// One log for both outputs and the end, so their order shows: "out", "err" or "end", then what came.
function streams(source, options = {}) {
  const log = [];
  try {
    const app = run(source, (line) => log.push(["out", line]), { ...options, printError: (line) => log.push(["err", line]), exit: (code) => log.push(["end", code]) });
    return { log, app };
  } catch (err) {
    if (!(err instanceof FolioError)) throw err;
    log.push(["mistake", err.message]);
    return { log };
  }
}

test("say ... to the error output and stop the program, on all three engines and in the compiler written in Folio", () => {
  const cases = [
    ['say "a"\nsay "oops: " 1 + 2 " " list of 1, "x" to the error output\nsay "b"', [["out", "a"], ["err", 'oops: 3 [1, "x"]'], ["out", "b"]]],
    ['say "a"\nstop the program\nsay "b"', [["out", "a"], ["end", 0]]],
    ['for each i from 1 to 3\n    say i\n    if i is 2\n        stop the program with 0.1 * 30\n    end\nend', [["out", "1"], ["out", "2"], ["end", 3]]],
    // no try catches it, however deep
    ["to f with n\n    try\n        if n is 0\n            stop the program with 4\n        end\n        f(n - 1)\n    if it fails\n        say \"caught\"\n    end\nend\nf(10)\nsay \"after\"", [["end", 4]]],
    ["stop the program with 255", [["end", 255]]],
    ["stop the program with 256", [["mistake", "line 1: 'stop the program with' needs a whole number from 0 to 255, not 256"]]],
    ["stop the program with 1.5", [["mistake", "line 1: 'stop the program with' needs a whole number from 0 to 255, not 1.5"]]],
    ["try\n    stop the program with \"2\"\nif it fails with why\n    say why\nend", [["out", "'stop the program with' needs a whole number from 0 to 255, not text"]]],
    // too deep for the JIT and WebAssembly: the VM runs it again, and says nothing twice
    ['say "a" to the error output\nsay "b"\nto deep with n\n    if n is 0\n        say "bottom" to the error output\n        stop the program with 5\n    end\n    deep(n - 1)\nend\ndeep(5000)',
      [["err", "a"], ["out", "b"], ["err", "bottom"], ["end", 5]]],
    ['set c to run program "tool" with (list of "a")', [["mistake", "line 1: can't run programs here: only a program made by folio build can"]]],
    ['set c to run program "x" with (list of "a", "b")', [["mistake", "line 1: can't run programs here: only a program made by folio build can"]]],
    ['set c to run program "x" with (list of 5)', [["mistake", "line 1: 'run program ... with' needs text, not a number"]]],
    ["set c to run program 5", [["mistake", "line 1: 'run program' needs text, not a number"]]],
    ['set c to run program "x" with "a"', [["mistake", "line 1: 'run program ... with' needs a list, not text"]]],
    // words the phrases are made of are still names, and the phrases only start where they could never have
    // meant anything else
    ['set run to 1\nset program to 2\nset the to 3\nsay run + program + the\nto stop_it\n    return 0\nend\nset c to run\nsay c', [["out", "6"], ["out", "1"]]],
    ['repeat 2 times\n    say "x"\n    stop\nend\nsay "y"', [["out", "x"], ["out", "y"]]],
    ["say 1 to the errors", [["mistake", "line 1: expected 'the error output' but found 'the'"]]],
    ["say 1 to", [["mistake", "line 1: expected 'the error output' but found the end of the code"]]],
    ['run program "x"', [["mistake", "line 1: 'run program' gives back the number the program ended with, so it goes where a value goes: 'set code to run program ...'"]]],
    ["stop the", [["mistake", "line 1: 'stop' only works inside a loop (one made with 'repeat' or 'for each')"]]],
  ];
  const folio = folioCompiler(COMPILER);
  for (const [source, want] of cases) {
    for (const engine of ENGINES) assert.deepEqual(streams(source, { engine }).log, want, `${engine}: ${source}`);
    assert.deepEqual(compiled(folio, source), compiled(compileToJs, source), source);
    if (want[0][0] !== "mistake" || !/expected|gives back|only works/.test(want[0][1])) assert.equal(format(format(source)), format(source));
  }
  // an app's handler can stop it: events after that do nothing
  const app = 'say "ready"\nwhen a key is pressed with key\n    if key is "q"\n        say "bye" to the error output\n        stop the program with 3\n    end\n    say key\nend';
  for (const engine of ENGINES) {
    const { log, app: running } = streams(app, { engine });
    for (const key of ["a", "q", "b"]) running.send("key", [key]);
    assert.deepEqual(log, [["out", "ready"], ["out", "a"], ["err", "bye"], ["end", 3]], engine);
    assert.equal(running.stopped, 3, engine);
  }
  // a file used `as` a name: the names in its code are renamed, `stop the program` and `remove the file` too
  const files = { "runner.folio": 'set code to 3\nto quit\n    say "from the module" to the error output\n    stop the program with code\nend\nto clean with name\n    remove the file name\nend' };
  const using = `use "runner.folio" as runner\nsay runner's code\nrunner's clean("gone.txt")\nrunner's quit()\nsay "never"`;
  for (const engine of ENGINES) {
    const disk = memoryDisk({ "gone.txt": "x" });
    assert.deepEqual(streams(using, { engine, files: (name) => files[name], disk }).log, [["out", "3"], ["err", "from the module"], ["end", 3]], engine);
    assert.deepEqual([...disk.files.keys()], [], engine);
  }
  assert.deepEqual(compiled((s) => folio(s, files), using), compiled((s) => compileToJs(s, { files: (name) => files[name] }), using));
  // a test that stops the program with a number other than 0 fails; the debugger's timeline ends there
  assert.deepEqual(testFolio("to test_a\n    stop the program with 4\nend\nto test_b\n    say 1\n    stop the program\n    say 2\nend", { printError: () => {} }),
    [{ name: "test_a", said: [], stopped: 4 }, { name: "test_b", said: ["1"] }]);
  const { steps } = timeline("say 1 to the error output\nstop the program with 6\nsay 2");
  assert.deepEqual([steps.at(-1).done, steps.at(-1).stopped, steps.length], [true, 6, 3]);
  assert.deepEqual(problems("stop the program with 300\nsay 1"), ["1:1 fails: 'stop the program with' needs a whole number from 0 to 255, not 300",
    "2:1 never runs: this line can never run, because 'stop the program' comes first"]);
  assert.deepEqual(problems('set c to run program 5 with (list of "a")\nsay c'), ["1:10 fails: 'run program' needs text, not a number"]);
  // remove the file: on every engine, through what holds the files
  for (const engine of ENGINES) {
    const disk = memoryDisk({ "old.txt": "x", "keep.txt": "y" });
    const removing = 'remove the file "old.txt"\nsay "gone"\ntry\n    remove the file "old.txt"\nif it fails with why\n    say why\nend\nremove the file 5';
    assert.deepEqual(streams(removing, { engine, disk }).log, [["out", "gone"], ["out", "there is no file called 'old.txt'"], ["mistake", "line 8: a file name is text, not a number"]], engine);
    assert.deepEqual([...disk.files.keys()], ["keep.txt"], engine);
    assert.deepEqual(streams('remove the file "a"', { engine }).log, [["mistake", "line 1: this program removes a file, but there are no files here"]], engine);
  }
  assert.deepEqual(problems("remove the file 5"), ["1:1 fails: a file name is text, not a number"]);
});

// `read the folder "tests"`, which `folio test` needs to find tests: the names in a folder, in order, a folder's
// with / after it, through what holds the files, on every engine and in the compiler written in Folio
test("read the folder, on all three engines and in the compiler written in Folio", () => {
  const source = ['say read the folder "."', 'for each name in read the folder "data/"', "    say name", "end", "try",
    '    say read the folder "nowhere"', "if it fails with why", "    say why", "end", "say read the folder 5"].join("\n");
  const files = { "b.txt": "x", "A.txt": "y", "data/z.txt": "1", "data/a b.txt": "2", "data/sub/deep.txt": "3", "data/sub/more.txt": "4" };
  const folio = folioCompiler(COMPILER);
  for (const engine of ENGINES) {
    assert.deepEqual(streams(source, { engine, disk: memoryDisk(files) }).log, [["out", '["A.txt", "b.txt", "data/"]'],
      ["out", "a b.txt"], ["out", "sub/"], ["out", "z.txt"], ["out", "there is no folder called 'nowhere'"],
      ["mistake", "line 10: a folder name is text, not a number"]], engine);
    assert.deepEqual(streams('say read the folder "."', { engine }).log, [["mistake", "line 1: this program reads a folder, but there are no files here"]], engine);
    // its words are still names, and the phrase only starts where it could never have meant anything else
    assert.deepEqual(streams('set the to "b.txt"\nset folder to 2\nsay read the\nsay folder', { engine, disk: memoryDisk(files) }).log, [["out", "x"], ["out", "2"]], engine);
  }
  for (const program of [source, "say read the folder", 'set the to 1\nsay read the folder\n"x"']) {
    assert.deepEqual(compiled(folio, program), compiled(compileToJs, program), program);
  }
  assert.equal(format('say  read the folder   "x"'), 'say read the folder "x"\n');
  assert.deepEqual(problems('say read the folder 5\nsay length of read the folder "."'), ["1:5 fails: a folder name is text, not a number"]);
  // in a file used `as` a name, its name is renamed with the rest
  const used = { "lister.folio": 'set where to "data"\nto names\n    return read the folder where\nend' };
  const using = 'use "lister.folio" as lister\nsay lister\'s names()';
  for (const engine of ENGINES) {
    assert.deepEqual(streams(using, { engine, files: (name) => used[name], disk: memoryDisk(files) }).log, [["out", '["a b.txt", "sub/", "z.txt"]']], engine);
  }
  assert.deepEqual(compiled((s) => folio(s, used), using), compiled((s) => compileToJs(s, { files: (name) => used[name] }), using));
});

// \r in text is an r, as SPEC.md promises every Folio 1 (a backslash before a letter but n or t is that letter), on
// every engine and in the compiler written in Folio, and tidy leaves it as written; and check() says where it's
// written, in a value in text too, as a carriage return was likely meant (DESIGN §175). \\r is a backslash and an r.
test("\\r in text is an r, as Folio 1 promises, and check() says where it's written", () => {
  const source = [
    'say ("a\\rb\\tc\\nd") as bytes',
    'say length of "\\r"',
    'say "\\r" is (list of 13) as bytes as text',
    "set n to 4",
    'say ("x{n}\\r\\n") as bytes',
    'say list of "\\r", "r", "\\\\r", "\\q"',
    'say split "one\\r\\ntwo" by "\\r\\n"',
    'say "{("\\r")} and \\\\r"',
  ].join("\n");
  const want = [["out", "(7 bytes: 97, 114, 98, 9, 99, 10, 100)"], ["out", "1"], ["out", "no"], ["out", "(4 bytes: 120, 52, 114, 10)"],
    ["out", '["r", "r", "\\\\r", "q"]'], ["out", '["one", "two"]'], ["out", "r and \\r"]];
  for (const engine of ENGINES) assert.deepEqual(streams(source, { engine }).log, want, engine);
  const folio = folioCompiler(COMPILER);
  assert.deepEqual(compiled(folio, source), compiled(compileToJs, source));
  assert.equal(format(source), `${source}\n`);
  const message = "'\\r' is the letter r in Folio 1, not a carriage return: for one, write (list of 13) as bytes as text";
  assert.deepEqual(check(source).map((p) => [p.line, p.col, p.kind, p.message]),
    [[1, 8, "looks wrong", message], [2, 16, "looks wrong", message], [3, 6, "looks wrong", message], [5, 11, "looks wrong", message],
      [6, 14, "looks wrong", message], [7, 15, "looks wrong", message], [7, 28, "looks wrong", message], [8, 9, "looks wrong", message]]);
  assert.deepEqual(check('say "\\\\r, \\\\n and r"'), []);
});

// `[1, 2, 3]` is a list, as `list of 1, 2, 3` is, and ends at its `]`, so it can be one input of several, inside
// another, empty, carried over lines after a comma, or a list made `for each` (DESIGN §177): on every engine, the
// compiler written in Folio writing the same JavaScript, tidy writing it the one way, and its mistakes said. A `[`
// was a mistake before, so no program that ran means anything else now.
test("[1, 2, 3] is a list, on every engine and in the compiler written in Folio", () => {
  const source = [
    "to pair with a, b",
    "    return [b, a]",
    "end",
    "set xs to [3, 1, 2]",
    "say xs",
    "say []",
    "say [[1, 2], [3], []]",
    "say pair([1, 2], [3])",
    "say item 2 of [10, 20, 30]",
    "say length of [xs, xs]",
    "say [x * 2 for each x in xs where x is greater than 1]",
    "say [1,",
    "    2,",
    "]",
    "for each n in [5, 6]",
    "    say n",
    "end",
    "say list of [1], 2",
  ].join("\n");
  const want = ["[3, 1, 2]", "[]", "[[1, 2], [3], []]", "[[3], [1, 2]]", "20", "2", "[6, 4]", "[1, 2]", "5", "6", "[[1], 2]"].map((line) => ["out", line]);
  for (const engine of ENGINES) assert.deepEqual(streams(source, { engine }).log, want, engine);
  const folio = folioCompiler(COMPILER);
  for (const program of [source, "say [1, 2", "say [1 2]", "say ]", "say [", "set x to [,]"]) {
    assert.deepEqual(compiled(folio, program), compiled(compileToJs, program), program);
  }
  assert.deepEqual(streams("say [1, 2", { engine: "vm" }).log, [["mistake", "line 1: expected ']' but found the end of the code"]]);
  assert.deepEqual(streams("say [1 2]", { engine: "vm" }).log, [["mistake", "line 1: expected ']' but found '2'"]]);
  assert.equal(format("say [ 1,2 , [3 ] ]\nset y to f( [1] , [ ] )\nto f with a, b\n    return a\nend"),
    "say [1, 2, [3]]\nset y to f([1], [])\nto f with a, b\n    return a\nend\n");
  assert.deepEqual(problems("set xs to [1, 2]\nsay xs + 1"), ["2:8 fails: can't use '+' on a list and a number"]);
});

test("x is a number, some text, a list, a dog...: what kind a value is, on every engine and in the compiler written in Folio", () => {
  const source = [
    "kind dog with name",
    "    to speak with self",
    "        return self's name + \" barks\"",
    "    end",
    "end",
    "kind cat with name",
    "    to speak with self",
    "        return \"meow\"",
    "    end",
    "end",
    "set things to [1, \"one\", yes, [1], (record with b 1), (dictionary where \"b\" is 1), (2) bytes, dog(\"Rex\"), function with x gives x, nothing, 5 km, cat(\"Tom\")]",
    "for each v in things",
    "    say [v is a number, v is some text, v is either yes or no, v is a list, v is a record, v is a dictionary, v is bytes, v is a function, v is a dog, v is not a cat]",
    "end",
    "say dog(\"Rex\") is a dog",
    "say 5 is not some text",
    "if \"x\" is some text and 3 is not a list",
    "    say \"fine\"",
    "end",
    "expect 5 is a number",
  ].join("\n");
  const row = (...yes) => `[${[...Array(10)].map((_, k) => (yes.includes(k) ? "yes" : "no")).join(", ")}]`;
  const want = [row(0, 9), row(1, 9), row(2, 9), row(3, 9), row(4, 9), row(5, 9), row(6, 9), row(4, 8, 9), row(7, 9), row(9), row(9), row(4), "yes", "yes", "fine"]
    .map((line) => ["out", line]);
  for (const engine of ENGINES) assert.deepEqual(streams(source, { engine }).log, want, engine);
  // a say's values stand side by side: where the file may give `a` a value, `say 1 is a dog` says 1 is a, then
  // dog, as it did before, and in brackets it's what kind 1 is
  const sideBySide = "set a to 1\nset dog to \"!\"\nsay 1 is a dog\nsay (1 is a dog)\nset xs to [1]\nsay xs is a list of 1, 2\nsay 1 is a number";
  const kept = "to f with a, b\n    return a\nend\nset either to 1\nset some to 2\nset text to 3\nsay 1 is either yes or no\nsay 2 is some text";
  for (const engine of ENGINES) {
    assert.deepEqual(streams(sideBySide, { engine }).log, ["yes!", "no", "no[1, 2]", "yes"].map((line) => ["out", line]), engine);
    assert.deepEqual(streams(kept, { engine }).log, ["yesyes", "yes3"].map((line) => ["out", line]), engine);
    assert.deepEqual(streams("say 1 is a dog\nsay \"t\" is some text", { engine }).log, [["out", "no"], ["out", "yes"]], engine);
  }
  assert.deepEqual(streams("say 1 is a text", { engine: "vm" }).log, [["mistake", "line 1: for whether a value is text, write 'is some text'"]]);
  const folio = folioCompiler(COMPILER);
  for (const program of [source, sideBySide, kept, "say 1 is a text", "say x is", "say 1 is either yes", "use \"a.folio\"\nsay 1 is a dog"]) {
    assert.deepEqual(compiled(folio, program), compiled(compileToJs, program), program);
  }
});

test("add x to r's items, to count of r, to item \"a\" of counts: add to a field or an item, on every engine and in the compiler written in Folio", () => {
  const source = [
    "kind basket with items",
    "    to put with self, thing",
    "        add thing to self's items",
    "    end",
    "end",
    "set b to basket([])",
    "b's put(\"apple\")",
    "b's put(\"pear\")",
    "say b's items",
    "set r to record with count 1, name \"a\", tags [\"x\"]",
    "add 2 to r's count",
    "add \"b\" to name of r",
    "add \"y\" to r's tags",
    "say r",
    "set counts to dictionary where \"a\" is 1",
    "add 5 to item \"a\" of counts",
    "set xs to [1, [2]]",
    "add 3 to item 2 of xs",
    "add 10 to item 1 of xs",
    "say counts \" \" xs",
    "set bs to (3) bytes",
    "add 7 to byte 2 of bs",
    "say bs",
    "set n to record with inner (record with total 1)",
    "add 4 to n's inner's total",
    "say n"
  ].join("\n");
  const want = ['["apple", "pear"]', '(record with count 3, name "ab", tags ["x", "y"])', '(dictionary where "a" is 6) [11, [2, 3]]', "(3 bytes: 0, 7, 0)",
    "(record with inner (record with total 5))"].map((line) => ["out", line]);
  for (const engine of ENGINES) {
    assert.deepEqual(streams(source, { engine }).log, want, engine);
    assert.deepEqual(streams("set r to record with count 1\nadd \"x\" to r's count", { engine }).log, [["mistake", "line 2: can't add text to a number"]], engine);
    assert.deepEqual(streams("set r to record with count 1\nadd 1 to r's nope", { engine }).log, [["mistake", "line 2: this record has no 'nope'"]], engine);
  }
  // in a file used as a name, whose every name is renamed once, the item read and the item set too (DESIGN §188)
  const used = { "m.folio": 'set d to dictionary where "a" is 1\nadd 5 to item "a" of d\nto put with name, x\n    if not (name is in d)\n        set item name of d to 0\n    end\n    add x to item name of d\nend\n' };
  for (const engine of ENGINES) {
    assert.deepEqual(streams('use "m.folio" as m\nm\'s put("b", 2)\nm\'s put("a", 1)\nsay m\'s d', { engine, files: (n) => used[n] }).log,
      [["out", '(dictionary where "a" is 7, "b" is 2)']], engine);
  }
  const folio = folioCompiler(COMPILER);
  for (const program of [source, "add 1 to r's f()", "add 1 to r's", "add 1 to item of xs", "add 1 to x of"]) {
    assert.deepEqual(compiled(folio, program), compiled(compileToJs, program), program);
  }
});

test('text after """, on the lines up to one with only """: on every engine, in the compiler written in Folio, and tidied', () => {
  const source = [
    'set name to "Sam"',
    'set poem to """',
    '    Roses are "red",',
    '      violets \\n are {name}',
    "",
    '    """',
    "say poem",
    "say length of poem",
    "to page with title",
    '    return """',
    "        <h1>",
    '        """ ',
    "end",
    "say page(1)",
    'say """',
    '"""',
    'say """""" "!"',
  ].join("\n");
  const want = ['Roses are "red",\n  violets \\n are {name}\n', "41", "<h1>", "", "!"].map((line) => ["out", line]);
  for (const engine of ENGINES) assert.deepEqual(streams(source, { engine }).log, want, engine);
  const crlf = 'set x to """  \r\n\t a\r\n\r\n\t   b\r\n\t """\r\nsay x';
  assert.deepEqual(streams(crlf, { engine: "vm" }).log, [["out", "a\n\n  b"]]);
  const wrong = ['say """\n    a\n  b\n    """', 'say """\n    a\n', 'say """\n  \u0001\n  """', 'say """ x\n"""'];
  assert.deepEqual(wrong.map((w) => streams(w, { engine: "vm" }).log), [
    [["mistake", 'line 3: this line of the text starts left of the """ that ends it']],
    [["mistake", 'line 1: this text has no line with only """ to end it']],
    [["mistake", "line 2: text can't hold a control character, but for a tab"]],
    [["mistake", "line 1: this text is missing its closing quote"]],
  ]);
  const folio = folioCompiler(COMPILER);
  for (const program of [source, crlf, ...wrong]) assert.deepEqual(compiled(folio, program), compiled(compileToJs, program), program);
  assert.equal(format('to f\n  say """\n      a\n\n        b\n      """\nend\nset   x to """\n"""'),
    'to f\n    say """\n        a\n\n          b\n        """\nend\nset x to """\n    """\n');
});

test("Folio's own words as field names, where no phrase starts: r's length, record with read yes, in order by number", () => {
  const source = [
    "set r to record with read yes, length 3, list [1], kind \"x\"",
    "say r's read \" \" r's length \" \" r's list",
    "set r's length to 4",
    "add 1 to r's length",
    "say r",
    "set f to record with split (function with s gives s + \"!\")",
    "say f's split()",
    "set rows to [(record with number 2), (record with number 1)]",
    "say rows in order by number"
  ].join("\n");
  const want = ["yes 3 [1]", '(record with read yes, length 5, list [1], kind "x")', '(record with split <function function on line 6>)!',
    "[(record with number 1), (record with number 2)]"].map((line) => ["out", line]);
  for (const engine of ENGINES) assert.deepEqual(streams(source, { engine }).log, want, engine);
  const folio = folioCompiler(COMPILER);
  for (const program of [source, "set read to 1", "say length of r's", "to read with x\nend"]) assert.deepEqual(compiled(folio, program), compiled(compileToJs, program), program);
  assert.deepEqual(streams("set read to 1", { engine: "vm" }).log, [["mistake", "line 1: 'read' is a Folio word, so it can't be used as a variable name"]]);
});

test("a record's own function called in a file used as a name is the record's: one's cost() in cart.folio, used as cart", () => {
  const files = {
    "cart.folio": "kind thing with price\n    to cost with self\n        return self's price * 2\n    end\nend\nto total with things\n    set sum to 0\n    for each one in things\n        set sum to sum + one's cost()\n    end\n    return sum\nend\n",
    "wrong.folio": "to cost_of with r\n    return r's nope()\nend\n",
  };
  const source = "use \"cart.folio\" as cart\nsay cart's total([cart's thing(3), cart's thing(4)])";
  const wrong = "use \"wrong.folio\" as w\nsay w's cost_of(record with price 1)";
  for (const engine of ENGINES) {
    assert.deepEqual(streams(source, { engine, files: (n) => files[n] }).log, [["out", "14"]], engine);
    assert.deepEqual(streams(wrong, { engine, files: (n) => files[n] }).log, [["mistake", "wrong.folio, line 2: there is no function called 'nope'"]], engine);
  }
});

// ---------- tidying ----------

test("format() tidies code the one way, without changing a piece of it, and tidy code stays as it is", () => {
  const messy = [
    "to   area with w,h", "return w*h", "  end", "", "", "", "if area( 2,3 ) is 6   # check", '        say "six"',
    "# a note before else", "else", 'say  "no"', "end", "set l to list of 1 ,2,", " 3", "say - 5", "try", "say 1/0",
    "if it fails with why", " say why", "end", "set r to record with label -1, x (2 + 3)", "move forward (1 + 2)", "", "",
  ].join("\n");
  const tidy = [
    "to area with w, h", "    return w * h", "end", "", "if area(2, 3) is 6   # check", '    say "six"',
    "    # a note before else", "else", '    say "no"', "end", "set l to list of 1, 2,", "    3", "say -5", "try",
    "    say 1 / 0", "if it fails with why", "    say why", "end", "set r to record with label -1, x (2 + 3)",
    "move forward (1 + 2)", "",
  ].join("\n");
  assert.equal(format(messy), tidy);
  assert.equal(format(tidy), tidy);
  for (const source of Object.values(examples)) assert.equal(format(source), `${source}\n`); // they only lack the last new line
  for (const folder of [".", "tools", "apps"]) { // and all the Folio here is tidy
    for (const file of readdirSync(new URL(`./${folder}/`, import.meta.url)).filter((f) => f.endsWith(".folio"))) {
      const text = readFileSync(new URL(`./${folder}/${file}`, import.meta.url), "utf8");
      assert.equal(format(text), text, `${folder}/${file}`);
    }
  }
  assert.throws(() => format("if yes\n    say 1"), FolioError);
  let tidied = 0;
  for (const source of brokenPrograms(7, 2000)) {
    let once;
    try {
      once = format(source); // which itself checks that every piece is the same
    } catch (err) {
      if (err instanceof FolioError) continue;
      throw err;
    }
    assert.equal(format(once), once, source);
    tidied++;
  }
  assert.ok(tidied > 500, `only ${tidied} could be tidied`);
});

// ---------- the tools written in Folio ----------

const tool = (name) => readFileSync(new URL(`./tools/${name}`, import.meta.url), "utf8");

test("picture.folio writes the same BMP picture on all three engines", () => {
  const pictures = ENGINES.map((engine) => {
    const disk = memoryDisk();
    assert.equal(output(tool("picture.folio"), { engine, disk, args: ["60", "40", "p.bmp"] }), "drew the Mandelbrot set, 60 by 40, in p.bmp", engine);
    return disk.files.get("p.bmp");
  });
  const [bmp] = pictures;
  assert.equal(String.fromCharCode(bmp[0], bmp[1]), "BM");
  assert.equal(bmp.length, 54 + 60 * 3 * 40); // 180 bytes a row, which 4 divides already
  assert.deepEqual([bmp[18], bmp[22], bmp[28]], [60, 40, 24]); // width, height, bits per pixel
  assert.ok(bmp.subarray(54).some((b) => b > 0) && bmp.subarray(54).some((b) => b === 0)); // colours, and the black set
  for (const other of pictures) assert.deepEqual(other, bmp);
});

test("wordcount.folio counts a file's words, on all three engines", () => {
  for (const engine of ENGINES) {
    const disk = memoryDisk({ "story.txt": tool("story.txt") });
    assert.equal(output(tool("wordcount.folio"), { engine, disk, args: ["story.txt", "3"] }), [
      "290 words, 107 different ones",
      "the  ██████████████████████████████ 45",
      "and  █████████████ 20",
      "it   ███████ 11",
    ].join("\n"), engine);
  }
  assert.equal(error(tool("wordcount.folio"), {}).reason, "which file? write: wordcount story.txt");
});

test("json.folio passes its own tests, json.test.folio, on all three engines", () => {
  for (const engine of ENGINES) {
    const results = testFolio(tool("json.test.folio"), { engine, files: (name) => tool(name) });
    assert.deepEqual(results.map((r) => [r.name, r.error?.message]), [
      ["test_values", undefined], ["test_lists_and_objects", undefined], ["test_spaces_and_lines", undefined],
      ["test_escapes", undefined], ["test_mistakes", undefined],
    ], engine);
  }
});

test("text.folio, dates.folio, hash.folio, base64.folio, big.folio, xml.folio, zip.folio, toml.folio, options.folio, collections.folio, lists.folio, stats.folio, arrays.folio, memory.folio, ai.folio, properties.folio, mcp.folio, pdf.folio, xlsx.folio and page.folio pass their own tests on all three engines", () => {
  const found = (name) => (name === "math.folio" ? readFileSync(new URL("./math.folio", import.meta.url), "utf8") : tool(name));
  for (const engine of ENGINES) {
    for (const [file, names] of [
      ["text.test.folio", ["test_whole_matches", "test_finding", "test_replacing_and_splitting", "test_no_endless_loops",
        "test_bad_patterns", "test_numbers", "test_widths", "test_csv"]],
      ["dates.test.folio", ["test_days", "test_four_hundred_years", "test_months_and_weekdays", "test_reading_and_writing",
        "test_today", "test_mistakes"]],
      ["hash.test.folio", ["test_known_hashes", "test_block_edges", "test_text_and_bytes", "test_other_hashes", "test_hmac", "test_pbkdf2",
        "test_hex_and_mistakes"]],
      ["base64.test.folio", ["test_rfc_4648", "test_text_and_bytes", "test_passing_over"]],
      ["toml.test.folio", ["test_values", "test_multiline_strings", "test_tables", "test_writing", "test_mistakes"]],
      ["options.test.folio", ["test_reading", "test_help", "test_mistakes"]],
      ["collections.test.folio", ["test_counting", "test_queue", "test_heap", "test_sorted"]],
      ["lists.test.folio", ["test_shapes", "test_choosing", "test_functions", "test_sorting"]],
      ["stats.test.folio", ["test_middles", "test_spread", "test_two_sets", "test_mistakes"]],
      ["arrays.test.folio", ["test_making", "test_element_by_element", "test_broadcasting", "test_matrices", "test_along_axes", "test_shapes",
        "test_machine_code_agrees", "test_nan_and_infinity", "test_floats", "test_mistakes"]],
      ["ai.test.folio", ["test_requests", "test_events_however_they_come", "test_a_fallback_part_of_the_way", "test_vectors"]],
      ["sync.test.folio", ["test_lock", "test_semaphore", "test_holding", "test_flag", "test_queue", "test_tasks"]],
      ["big.test.folio", ["test_reading_and_writing", "test_adding_and_taking", "test_multiplying", "test_dividing",
        "test_comparing", "test_mistakes", "test_more", "test_more_mistakes"]],
      ["fractions.test.folio", ["test_making", "test_sums", "test_comparing_and_rounding", "test_mistakes"]],
      ["sets.test.folio", ["test_making_and_finding", "test_combining", "test_showing"]],
      ["memory.test.folio", ["test_whole_numbers", "test_floats_and_doubles", "test_many_at_once", "test_blocks", "test_mistakes", "test_layouts", "test_views", "test_atomics"]],
      ["properties.test.folio", ["test_making", "test_the_same_seed_makes_the_same_values", "test_properties_that_hold",
        "test_the_simplest_value_that_shows_it", "test_a_mistake_counts_and_the_seed_says_how_to_see_it_again", "test_mistakes",
        "test_json_reads_what_folio_writes", "test_text_splits_and_joins_back"]],
      ["images.test.folio", ["test_reading_png", "test_reading_jpeg", "test_round_trips", "test_editing", "test_a_png_is_no_bigger_than_it_says", "test_mistakes"]],
      ["crypto.test.folio", ["test_known_answers", "test_round_trips", "test_mistakes"]],
      ["charts.test.folio", ["test_axis_numbers", "test_svg", "test_png", "test_mistakes"]],
      ["xml.test.folio", ["test_elements", "test_finding", "test_around_the_element", "test_entities_and_cdata",
        "test_writing", "test_mistakes"]],
      ["zip.test.folio", ["test_checks", "test_reading_what_zlib_makes", "test_round_trips", "test_archives", "test_no_more_than_it_should", "test_mistakes"]],
      ["mcp.test.folio", ["test_initialize", "test_a_version_it_doesnt_know_gets_its_newest", "test_notifications_have_no_reply",
        "test_tools_list", "test_tools_call", "test_a_tool_that_gives_a_list_gives_json", "test_a_tools_mistake_is_its_error",
        "test_unknown_tools_and_methods", "test_what_isnt_json", "test_resources", "test_prompts", "test_ping"]],
      ["pdf.test.folio", ["test_widths", "test_text_colours_and_lines", "test_paragraphs_wrap_to_their_width", "test_the_file_finds_its_objects",
        "test_mistakes"]],
      ["xlsx.test.folio", ["test_column_names", "test_round_trips", "test_reading_what_excel_writes", "test_mistakes"]],
      ["page.test.folio", ["test_text_is_shown_as_it_is", "test_controls_are_named", "test_boxes_lists_and_tables", "test_style_and_html",
        "test_a_sites_menus_links_and_forms", "test_an_address_that_runs_a_script_is_refused", "test_mistakes"]]]) {
      const results = testFolio(tool(file), { engine, files: found });
      assert.deepEqual(results.map((r) => [r.name, r.error?.message]), names.map((n) => [n, undefined]), `${file} on ${engine}`);
    }
  }
});

// The company libraries' own tests (DESIGN §110-§117), those that ask nothing of the system: yaml.folio, wire.folio,
// redis.folio and s3.folio on all three engines, and jwt.folio, postgres.folio and mysql.folio, whose RSA, SCRAM and
// PBKDF2 take the slower engines a while, on the JIT; machine.test.js runs them all in machine code, oauth.folio's too
test("yaml.folio, wire.folio, redis.folio, s3.folio, jwt.folio, postgres.folio and mysql.folio pass their own tests on the engines", () => {
  const cases = [
    ["yaml.test.folio", ENGINES, ["test_spec_examples", "test_invoice", "test_config_files", "test_scalars", "test_block_scalars", "test_flow_and_anchors", "test_writing", "test_mistakes"]],
    ["wire.test.folio", ENGINES, ["test_reading", "test_numbers", "test_doubles", "test_writing"]],
    ["redis.test.folio", ENGINES, ["test_commands_sent", "test_resp2_replies", "test_resp3_replies", "test_urls"]],
    ["s3.test.folio", ENGINES, ["test_s3_guide_examples", "test_presigned_url", "test_signature_suite", "test_where_requests_go", "test_store_mistakes"]],
    ["jwt.test.folio", ["jit"], ["test_rfc_examples", "test_making", "test_rsa_keys", "test_claims", "test_attacks"]],
    ["postgres.test.folio", ["jit"], ["test_scram", "test_md5_password", "test_query_messages", "test_reading_answers", "test_errors", "test_urls", "test_values"]],
    ["mysql.test.folio", ["jit"], ["test_handshake", "test_scrambles", "test_rsa_oaep", "test_statements_sent", "test_reading_answers", "test_errors", "test_urls"]],
  ];
  for (const [file, engines, names] of cases) {
    for (const engine of engines) {
      const results = testFolio(tool(file), { engine, files: tool });
      assert.deepEqual(results.map((r) => [r.name, r.error?.message]), names.map((n) => [n, undefined]), `${file} on ${engine}`);
    }
  }
});

// the language's own functions (DESIGN §97): folio.js's LANGUAGE and compiler.folio's language_text, the same
test("folio.js and compiler.folio have the same text for the language's own functions", () => {
  const written = /\nset language_text to "((?:[^"\\]|\\.)*)"\n/.exec(COMPILER)[1];
  assert.equal(written.replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c)), LANGUAGE);
});

test("webpage.folio is what make-web.mjs makes of index.html and the engine as they are", async () => {
  const { webpageFolio } = await import("./make-web.mjs");
  assert.ok(readFileSync(new URL("./webpage.folio", import.meta.url), "utf8") === webpageFolio(), "webpage.folio is behind: run node make-web.mjs");
});

// The page folio build --web makes: its loader, run as the page runs it, with blob: URLs made data: URLs here,
// gives modules whose imports find each other, so the engine they make runs a program as folio.js does
test("the page folio build --web makes has the whole engine, its modules finding one another", async () => {
  const { webpage, PLACE, MODULES } = await import("./make-web.mjs");
  const html = webpage();
  assert.equal(html.split(PLACE).length, 2);
  const loader = /<script>\n(    window\.FOLIO_APP[^]*?)\n  <\/script>/.exec(html)[1];
  const page = { window: {}, Blob: class { constructor([text]) { this.text = text; } },
    URL: { createObjectURL: (blob) => `data:text/javascript;base64,${Buffer.from(blob.text).toString("base64")}` } };
  vm.runInNewContext(`${loader}\nwindow.folioModule = folioModule; window.folioSources = folioSources;`, page);
  for (const name of MODULES) assert.equal(page.window.folioSources[name], readFileSync(new URL(`./${name}`, import.meta.url), "utf8"), name);
  const engine = await import(page.window.folioModule("folio.js"));
  const program = 'use "math.folio"\nsay sqrt(16)\nsay list of x * x for each x in list of 1, 2, 3';
  const said = [];
  engine.run(program, (line) => said.push(line), { files: (name) => (name === "math.folio" ? readFileSync(new URL("./math.folio", import.meta.url), "utf8") : undefined) });
  assert.deepEqual(said, ["4", "[1, 4, 9]"]);
});

test("stdlib.folio is what make-stdlib.mjs makes of the standard library's files as they are", async () => {
  const { stdlib } = await import("./make-stdlib.mjs");
  assert.ok(readFileSync(new URL("./stdlib.folio", import.meta.url), "utf8") === stdlib(), "stdlib.folio is behind: run node make-stdlib.mjs");
});

// learn.folio (DESIGN §162, §167): its own tests on every engine, on the processor, with a disk in memory for the
// weights it saves and loads
test("learn.folio passes its own tests, learn.test.folio, on all three engines", () => {
  const found = (name) => (name === "math.folio" ? readFileSync(new URL("./math.folio", import.meta.url), "utf8") : tool(name));
  const names = ["test_matrices", "test_gradients", "test_transformer_gradients", "test_custom", "test_small_floats", "test_floats", "test_saving", "test_training", "test_optimizers", "test_training_tools", "test_mistakes"];
  for (const engine of ENGINES) {
    const results = testFolio(tool("learn.test.folio"), { engine, files: found, disk: memoryDisk() });
    assert.deepEqual(results.map((r) => [r.name, r.error?.message]), names.map((n) => [n, undefined]), `learn.test.folio on ${engine}`);
  }
});

test("math.folio passes its own tests, math.test.folio, on all three engines", () => {
  const here = (name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
  for (const engine of ENGINES) {
    const results = testFolio(here("math.test.folio"), { engine, files: here });
    assert.deepEqual(results.map((r) => [r.name, r.error?.message]),
      ["test_logarithms", "test_powers", "test_square_roots", "test_angles", "test_rounding", "test_mistakes"].map((n) => [n, undefined]), engine);
  }
});

// ---------- a file used inside a module ----------

// A module that uses a file plainly gets its own copy of it, under the module's name, and the program can
// still use the same file for itself.
test("a file used inside a module is the module's own, and the program can use it too", () => {
  const files = { "lib.folio": "set x to 1\nto twice with n\n    return n * 2\nend", "m.folio": 'use "lib.folio"\nto get\n    return twice(x)\nend' };
  const reading = { files: (name) => files[name] };
  const program = 'use "m.folio" as m\nuse "lib.folio"\nset x to 5\nsay x " " m\'s get() " " m\'s x " " twice(x)';
  for (const engine of ENGINES) assert.equal(output(program, { engine, ...reading }), "5 2 1 10", engine);
  const folio = folioCompiler(COMPILER);
  assert.deepEqual(compiled((s) => folio(s, files), program), compiled((s) => compileToJs(s, reading), program));
});

// ---------- generated programs ----------

// The randomly broken programs above only break programs that exist. These are new ones, made from the
// grammar with every feature mixed in (generate.js): the three engines must do exactly the same with each,
// files and trails included; the compiler written in Folio must write the JIT's JavaScript; tidied code
// must run the same; and the checker must never say a line that runs in a finished program will fail.
test("generated programs: the engines, the compiler in Folio, the formatter and the checker all agree", () => {
  const folio = folioCompiler(COMPILER);
  const world = (engine, source) => {
    const said = [];
    const disk = memoryDisk({ "file.txt": "hello\nworld", "data.bin": new Uint8Array([1, 2, 3]), "data.csv": "Name,Price, x\n\"a, b\",1.5,\r\n\nb,-2,\"q\"\"uote\"\nc,3\n" });
    try {
      run(source, (line) => said.push(line), { engine, maxSteps: 5_000, disk, args: ["one", "2"] });
      return { said, files: [...disk.files] };
    } catch (err) {
      if (!(err instanceof FolioError)) assert.fail(`the ${engine} crashed with ${err.stack}\non this program:\n${source}`);
      return { said, files: [...disk.files], error: [err.message, err.col, err.trail] };
    }
  };
  let finished = 0;
  generatePrograms(2026, 1500).forEach((source, i) => {
    const vm = world("vm", source);
    assert.deepEqual(world("jit", source), vm, source);
    assert.deepEqual(world("wasm", source), vm, `wasm: ${source}`);
    if (i % 10 === 0) assert.deepEqual(compiled(folio, source), compiled(compileToJs, source), source);
    let tidy;
    try {
      tidy = format(source);
    } catch (err) {
      if (err instanceof FolioError) return; // code that can't be read: the engines agreed on that above
      throw err;
    }
    assert.equal(format(tidy), tidy, source);
    assert.deepEqual(world("vm", tidy), vm, `tidied: ${source}`);
    if (vm.error) return;
    finished++;
    const ran = new Set(timeline(source, { limit: 20_000 }).steps.map((step) => step.line));
    for (const p of problems(source)) {
      const [line] = p.split(":").map(Number);
      if (p.includes(" fails: ") && !catches(source)) assert.ok(!ran.has(line), `said line ${line} fails, but it ran fine:\n${source}`);
    }
  });
  assert.ok(finished > 20, `only ${finished} programs finished`);
});

// ---------- drawing for apps ----------

test("the turtle draws boxes, circles and text, moves to a spot, and clear wipes the picture, on all three engines", () => {
  const source = [
    "move forward 10",
    "clear",
    'pen color "red"',
    "draw box at 10, 20 size 30 by 40",
    "draw circle at 0, 0 size 5",
    'draw "Score: " + 3 at -50, 100',
    'draw "Big" at 0, 0 size 30',
    "move to 50, 60",
    "pen up",
    "move to 0, 0",
  ].join("\n");
  for (const engine of ENGINES) {
    const drawn = [];
    run(source, () => {}, { engine, draw: (d) => drawn.push(d) });
    assert.deepEqual(drawn, [
      { x1: 0, y1: 0, x2: 0, y2: 10, color: "#4f8ff7", width: 2 },
      { clear: true },
      { shape: "box", x: 10, y: 20, width: 30, height: 40, color: "red" },
      { shape: "circle", x: 0, y: 0, radius: 5, color: "red" },
      { shape: "text", text: "Score: 3", x: -50, y: 100, size: 16, color: "red" },
      { shape: "text", text: "Big", x: 0, y: 0, size: 30, color: "red" },
      { x1: 0, y1: 10, x2: 50, y2: 60, color: "red", width: 2 },
    ], engine);
  }
});

// ---------- random numbers ----------

// Real randomness has to be given; a run handed to the VM gets the same numbers again.
test("random number from uses the randomness it's given, and a hand-over to the VM gets the same numbers", () => {
  const counts = new Map();
  run("repeat 6000 times\n    say random number from 1 to 3\nend", (line) => counts.set(line, (counts.get(line) ?? 0) + 1), { random: Math.random });
  assert.deepEqual([...counts.keys()].sort(), ["1", "2", "3"]);
  for (const n of counts.values()) assert.ok(n > 1700 && n < 2300, `${n} of 6000`); // about a third each
  const deep = "say random number from 1 to 1000000\nto deep with n\n    if n is 0\n        return random number from 1 to 1000000\n    end\n    return deep(n - 1)\nend\nsay deep(3000)";
  const real = () => Math.random();
  for (const engine of ENGINES) {
    const fixed = [0.5, 0.25, 0.75];
    let i = 0;
    const random = () => fixed[i++ % fixed.length];
    assert.equal(output(deep, { engine, random }), "500001\n250001", engine);
    assert.equal(i, 2, `${engine} asked for ${i} random numbers`); // the VM's second run got them again, not new ones
  }
  assert.notEqual(output("say random number from 1 to 1000000000", { random: real }), output("say random number from 1 to 1000000000", { random: real }));
});

// ---------- sound ----------

// What each engine hands to `play`, in order, and what it says and stops with, as `streams` has it.
function sounds(source, options = {}) {
  const played = [];
  const { log } = streams(source, { ...options, play: (sound) => played.push(sound) });
  return { played, log };
}
const NOTE = (hertz, seconds) => ({ hertz, seconds });

test("play note and play a beep make the same sounds on all three engines, and in the compiler written in Folio", () => {
  const source = [
    'play note "C" for 0.5 seconds', // middle C: octave 4 unless it says
    'play note "A4" for 200 milliseconds',
    "play a beep",
    "play note 440 for 1 second", // a number is a pitch in hertz
    'play note "rest" for 0.25 seconds', // silence, which still takes its turn
    'play note "Bb3" for 1 minute',
    'play note "c#5" for 10 milliseconds',
    'play note "Cb4" for 0 seconds', // B3, the B below
    'play note "B#9" for 1 millisecond', // C10
    'play note "A0" for 0.1 seconds',
    "set tune to list of \"E\", \"D\", 523.25",
    "for each pitch in tune",
    "    play note pitch for 3 * 100 milliseconds", // the unit at the end counts what comes before it
    "end",
  ].join("\n");
  const want = [NOTE(261.6255653005986, 0.5), NOTE(440, 0.2), NOTE(880, 0.2), NOTE(440, 1), NOTE(0, 0.25), NOTE(233.08188075904496, 60),
    NOTE(554.3652619537442, 0.01), NOTE(246.94165062806206, 0), NOTE(16744.036179238312, 0.001), NOTE(27.5, 0.1),
    NOTE(329.6275569128699, 0.3), NOTE(293.6647679174076, 0.3), NOTE(523.25, 0.3)];
  for (const engine of ENGINES) assert.deepEqual(sounds(source, { engine }), { played: want, log: [] }, engine);
  const folio = folioCompiler(COMPILER);
  const cases = [
    source,
    // the words a sound is made of are still names, and the phrases only start where nothing else could
    'set play to "a"\nset note to 2\nset beep to 3\nset a to 4\nsay play + note + beep + a\nto play_it with note\n    play note note for 1 second\nend\nplay_it(30)',
    'to play with a\n    say "my own " a\nend\nplay 3\nplay(4)',
    'play note "H" for 1 second',
    'play note "C" for -1 seconds',
    'play note "C" for -n seconds',
    'play note "C" for 1',
    'play note "C"',
    "play note",
    "play beep",
    "beep",
    'play note "C" for 2 km',
    'when a key is pressed with key\n    play note key for 100 milliseconds\nend\nevery 1 second\n    play a beep\nend',
  ];
  for (const s of cases) {
    assert.deepEqual(compiled(folio, s), compiled(compileToJs, s), s);
    try {
      assert.equal(format(format(s)), format(s), s);
    } catch (err) {
      if (!(err instanceof FolioError)) throw err;
    }
  }
  assert.deepEqual(sounds(cases[1]).log, [["out", "a234"]]);
  assert.deepEqual(sounds(cases[1]).played, [NOTE(30, 1)]);
  assert.deepEqual(sounds(cases[2]).log, [["out", "my own 3"], ["out", "my own 4"]]);
  // tidying: one space between the pieces, as everywhere
  assert.equal(format('play   note  "C"   for 0.5   seconds\n  play  a   beep\nif yes\nplay note -1 for - 2 seconds\nend'),
    'play note "C" for 0.5 seconds\nplay a beep\nif yes\n    play note -1 for -2 seconds\nend\n');
});

test("a sound's mistakes say what's wrong, the same on all three engines, and the checker finds them without running", () => {
  const hint = '(write A to G, maybe with # or b and an octave from 0 to 9, like "C#4", or "rest")';
  const mistakes = [
    ['play note "H" for 1 second', `there is no note called 'H' ${hint}`],
    ['play note "C10" for 1 second', `there is no note called 'C10' ${hint}`],
    ['play note "C4 " for 1 second', `there is no note called 'C4 ' ${hint}`],
    ['play note "Cbb" for 1 second', `there is no note called 'Cbb' ${hint}`],
    ['play note "" for 1 second', `there is no note called '' ${hint}`],
    ["play note 5 for 1 second", "a note's pitch is from 20 to 20000 hertz, not 5"],
    ["play note -440 for 1 second", "a note's pitch is from 20 to 20000 hertz, not -440"],
    ["play note 20000.5 for 1 second", "a note's pitch is from 20 to 20000 hertz, not 20000.5"],
    ["play note yes for 1 second", "'play note' needs a note like \"C4\" or a number, not yes/no"],
    ["play note list of 1 for 1 second", "'play note' needs a note like \"C4\" or a number, not a list"],
    ['play note "C" for -1 seconds', "a sound lasts from 0 to 60 seconds, not -1 seconds"],
    ['play note "C" for -5 milliseconds', "a sound lasts from 0 to 60 seconds, not -0.005 seconds"],
    ['play note "C" for 2 minutes', "a sound lasts from 0 to 60 seconds, not 120 seconds"],
    ['play note "C" for "a" seconds', "'play note ... for' needs a number, not text"],
    ['play note "H" for -1 seconds', `there is no note called 'H' ${hint}`], // the note first
    ['play note "C" for 1', "expected 'milliseconds' or 'seconds' but found the end of the code"],
    ['play note "C"', "expected 'for' but found the end of the code"],
    ['play note "C" for 1 km', "expected 'milliseconds' or 'seconds' but found the end of the code"],
    ["play beep", "there is no function called 'play' (to make a sound, write 'play note \"C\" for 1 second' or 'play a beep')"],
    ["beep", "there is no function called 'beep' (to make one, write 'play a beep')"],
  ];
  for (const [source, message] of mistakes) {
    for (const engine of ENGINES) assert.deepEqual(sounds(source, { engine }), { played: [], log: [["mistake", `line 1: ${message}`]] }, `${engine}: ${source}`);
    const found = check(source);
    assert.deepEqual(found.map((p) => p.message), [message], source);
  }
  // a try catches one, and the sounds before a mistake were played
  for (const engine of ENGINES) {
    assert.deepEqual(sounds('try\n    play note "Q" for 1 second\nif it fails with why\n    say why\nend\nplay a beep', { engine }),
      { played: [BEEP], log: [["out", `there is no note called 'Q' ${hint}`]] }, engine);
    assert.deepEqual(sounds('play note "C" for 1 second\nplay note "C" for -1 seconds\nplay a beep', { engine }),
      { played: [NOTE(261.6255653005986, 1)], log: [["mistake", "line 2: a sound lasts from 0 to 60 seconds, not -1 seconds"]] }, engine);
  }
  // the checker only speaks when it's sure: of a note or a time written out, or of a kind that can't be one
  assert.deepEqual(problems('set n to "C"\nplay note n for 0.5 seconds\nset t to "x"\nplay note 440 for t seconds\nset l to list of 1\nplay note l for 1 second'),
    ["4:1 fails: 'play note ... for' needs a number, not text", "6:1 fails: 'play note' needs a note like \"C4\" or a number, not a list"]);
  // (what a function gives is known from its returns: this f gives what it's given, which could be anything)
  assert.deepEqual(problems('to f with x\n    return x\nend\nplay note "Q" for f(1) seconds\nplay note f(1) for -1 seconds'), [`4:1 fails: there is no note called 'Q' ${hint}`]);
});

test("a hand-over to the VM plays nothing twice, and an app's handlers make sounds as events come", () => {
  const deep = 'play note "C" for 0.5 seconds\nto deep with n\n    if n is 0\n        play a beep\n        return 0\n    end\n    return deep(n - 1)\nend\nsay deep(5000)\nplay note "E" for 0.5 seconds';
  const app = 'set n to 0\nwhen a key is pressed with key\n    add 1 to n\n    play note key for n * 100 milliseconds\nend\nevery 1 second\n    play a beep\nend\nplay note "rest" for 1 second';
  for (const engine of ENGINES) {
    assert.deepEqual(sounds(deep, { engine }), { played: [NOTE(261.6255653005986, 0.5), BEEP, NOTE(329.6275569128699, 0.5)], log: [["out", "0"]] }, engine);
    const played = [];
    const running = run(app, () => {}, { engine, play: (sound) => played.push(sound) });
    running.send("key", ["e"]);
    running.handle(1);
    running.send("key", ["g"]);
    assert.throws(() => running.send("key", ["x"]), { message: `line 4: there is no note called 'x' (write A to G, maybe with # or b and an octave from 0 to 9, like "C#4", or "rest")` });
    assert.deepEqual(played, [NOTE(0, 1), NOTE(329.6275569128699, 0.1), BEEP, NOTE(391.99543598174927, 0.2)], engine);
  }
});

// The samples the playground plays, and machine code too: close to a sine wave at the note's pitch, a quarter
// as loud as it could be, starting and ending at 0 with no click, and as a WAV file what FOLIO_SOUND gets.
test("a sound's samples are a wave at its pitch that fades in and out, and a WAV file holds them one after the other", () => {
  const samples = soundSamples(NOTE(440, 0.5));
  assert.equal(samples.length, 22050);
  assert.deepEqual([samples[0], samples.at(-1)], [0, 0]);
  assert.equal(Math.max(...samples.map(Math.abs)), 8192);
  for (let k = 1; k < 441; k++) assert.ok(Math.abs(samples[k]) <= Math.ceil((8192 * k) / 441), `sample ${k} is too loud for its fade`);
  let [first, last, ups] = [-1, -1, 0]; // where it goes up through 0, between the fades
  for (let k = 442; k < samples.length - 441; k++) {
    if (samples[k - 1] < 0 && samples[k] >= 0) {
      const at = k - 1 - samples[k - 1] / (samples[k] - samples[k - 1]);
      if (first < 0) first = at;
      else ups++;
      last = at;
    }
  }
  assert.ok(Math.abs((ups * 44100) / (last - first) - 440) < 0.01, `${(ups * 44100) / (last - first)} hertz`);
  for (let k = 0; k < 100; k++) assert.ok(Math.abs(samples[1000 + k] / 8192 - Math.sin((2 * Math.PI * 440 * (1000 + k)) / 44100)) < 0.002, "a sine wave, near enough");
  assert.deepEqual([...soundSamples(NOTE(0, 0.1))], new Array(4410).fill(0)); // a rest is silence
  assert.equal(soundSamples(NOTE(440, 0)).length, 0);
  const wav = soundWav([NOTE(440, 0.5), BEEP]);
  const view = new DataView(wav.buffer);
  const text = (at) => String.fromCharCode(...wav.slice(at, at + 4));
  assert.deepEqual([text(0), view.getUint32(4, true), text(8), text(12), view.getUint16(20, true), view.getUint16(22, true), view.getUint32(24, true),
    view.getUint16(34, true), text(36), view.getUint32(40, true)], ["RIFF", 36 + 2 * (22050 + 8820), "WAVE", "fmt ", 1, 1, 44100, 16, "data", 2 * (22050 + 8820)]);
  assert.equal(view.getInt16(44 + 2 * 100, true), samples[100]);
  assert.equal(soundWav([]).length, 44);
});

// ---------- apps ----------

const APP = [
  "set count to 0",
  'say "ready"',
  "when a key is pressed with key",
  "    add 1 to count",
  '    say "key " key " (" count ")"',
  "end",
  "when the mouse is clicked with x and y",
  '    say "click at " x ", " y',
  "    draw circle at x, y size 3",
  "end",
  "every 100 milliseconds",
  '    say "tick " count',
  "end",
  "when a key is pressed",
  '    say "and again"',
  "end",
].join("\n");

test("an app sets up its handlers, then each event runs the ones waiting for it, on all three engines", () => {
  for (const engine of ENGINES) {
    const said = [];
    const drawn = [];
    const app = run(APP, (line) => said.push(line), { engine, draw: (d) => drawn.push(d) });
    assert.deepEqual(app.waits, [{ event: "key" }, { event: "click" }, { event: "every", interval: 100 }, { event: "key" }], engine);
    assert.deepEqual(said, ["ready"], engine);
    app.send("key", ["left"]);
    app.send("click", [10, -20]);
    app.handle(2);
    app.send("key", ["a"]);
    app.send("drag", [1, 1]); // nothing waits for it
    assert.deepEqual(said, ["ready", "key left (1)", "and again", "click at 10, -20", "tick 1", "key a (2)", "and again"], engine);
    assert.deepEqual(drawn, [{ shape: "circle", x: 10, y: -20, radius: 3, color: "#4f8ff7" }], engine);
  }
  assert.equal(run('say "no handlers"', () => {}), undefined);
});

test("a handler's mistake says where, each event gets its own steps, and going too deep inside one moves the app to the VM", () => {
  const source = [
    "set total to 0",
    "to deep with n",
    "    if n is 0",
    "        return random number from 1 to 1000000",
    "    end",
    "    return deep(n - 1)",
    "end",
    "when a key is pressed with key",
    '    if key is "x"',
    "        say 1 / 0",
    "    end",
    '    if key is "deep"',
    '        say "deep " deep(3000)',
    "    end",
    "    add 1 to total",
    '    say "total " total',
    "end",
    "every 1 second",
    "    repeat 3000 times",
    "        add 1 to total",
    "    end",
    "end",
  ].join("\n");
  for (const engine of ENGINES) {
    const said = [];
    const app = run(source, (line) => said.push(line), { engine, maxSteps: 5000 });
    app.send("key", ["a"]);
    app.handle(1);
    app.handle(1); // 3,000 rounds each time: more than 5,000 in all, but each event counts its own
    app.send("key", ["deep"]); // too deep for the JIT and WebAssembly: the VM runs it all again, then this
    app.send("key", ["b"]);
    assert.deepEqual(said, ["total 1", "deep 627074", "total 6002", "total 6003"], engine);
    assert.throws(() => app.send("key", ["x"]), { name: "Error", message: "line 10: can't divide by zero" }, engine);
  }
});

// ---------- buttons and text boxes ----------

// A list to add to: a text box, and buttons that read it. "Deep" goes too deep for the JIT and WebAssembly, so
// the app moves to the VM in the middle, which must have what was typed in the box by then.
const FORM = [
  "set items to empty list",
  "to show",
  "    clear",
  '    draw text box "Item" at -100, 100',
  '    draw button "Add" at 110, 100',
  '    draw button "Deep" at 110, 60',
  "    for each i from 1 to length of items",
  "        draw item i of items at -100, 80 - 20 * i",
  "    end",
  "end",
  "to deep with n",
  "    if n is 0",
  '        return the text in the text box "Item"',
  "    end",
  "    return deep(n - 1)",
  "end",
  'when the button "Add" is clicked',
  '    add the text in the text box "Item" to items',
  '    say "added " the text in the text box "Item"',
  '    clear the text box "Item"',
  "    show()",
  "end",
  'when the button "Deep" is clicked',
  '    say "deep " deep(3000)',
  "end",
  'when enter is pressed in the text box "Item" with words',
  '    say "enter " words',
  "end",
  "when the mouse is clicked with x and y",
  '    say "click " x " " y',
  "end",
  "when a key is pressed with key",
  '    say "key " key',
  "end",
  "show()",
].join("\n");

test("buttons and text boxes take their clicks and keys, and keep what's typed through a move to the VM, on all three engines", () => {
  const drawings = [];
  for (const engine of ENGINES) {
    const said = [];
    const drawn = [];
    const app = run(FORM, (line) => said.push(line), { engine, draw: (d) => drawn.push(d) });
    assert.deepEqual(app.waits, [{ event: "button", label: "Add" }, { event: "button", label: "Deep" }, { event: "enter", label: "Item" },
      { event: "click" }, { event: "key" }], engine);
    app.send("key", ["a"]); // nothing has the focus: the key is the program's
    app.send("type", ["zz"]); // and typing goes nowhere
    app.send("click", [0, 110]); // the box: the focus, and not a click for the program
    app.send("key", ["h"]);
    app.send("type", ["H"]);
    app.send("type", ["i\n"]); // a control character is dropped
    app.send("key", ["x"]);
    app.send("key", ["enter"]);
    app.send("click", [120, 110]); // "Add", which leaves the focus where it was
    app.send("type", ["Yo"]);
    app.send("click", [115, 70]); // "Deep", too deep for the JIT and WebAssembly
    app.send("key", ["backspace"]);
    app.send("click", [0, -200]); // nothing there: the focus goes, and the program gets the click
    app.send("key", ["b"]);
    app.send("type", ["q"]);
    app.send("click", [160, 130]); // the corner of "Add" is inside it
    assert.deepEqual(said, ["key a", "enter Hi", "added Hi", "deep Yo", "click 0 -200", "key b", "added Y"], engine);
    assert.deepEqual(drawn.slice(0, 5), [
      { clear: true },
      { shape: "textbox", label: "Item", text: "", focused: false, cursor: 0, anchor: 0, left: 0, top: 0, x: -100, y: 100, width: 200, height: 30, color: "#4f8ff7" },
      { shape: "button", text: "Add", x: 110, y: 100, width: 50, height: 30, color: "#4f8ff7" },
      { shape: "button", text: "Deep", x: 110, y: 60, width: 60, height: 30, color: "#4f8ff7" },
      { textbox: "Item", text: "", focused: true, cursor: 0, anchor: 0, left: 0, top: 0 },
    ], engine);
    drawings.push(drawn);
  }
  assert.deepEqual(drawings[1], drawings[0]);
  assert.deepEqual(drawings[2], drawings[0]);
  const said = [];
  const full = run(FORM.replace('say "enter " words', 'say length of words'), (line) => said.push(line), { engine: "vm" });
  full.send("click", [0, 110]);
  full.send("type", ["x".repeat(50)]);
  full.send("key", ["enter"]);
  full.send("key", ["backspace"]);
  full.send("type", ["😀"]);
  full.send("key", ["enter"]);
  assert.deepEqual(said, ["40", "40"]); // a box holds 40 letters, an emoji counted as one
});

test("a button or text box is its label, the one drawn last is on top, and clear leaves what's typed", () => {
  const source = [
    'draw button "A" at 0, 0',
    'draw text box 7 at 0, 0', // on top of "A", and called "7"
    'when the button "A" is clicked',
    '    say "A"',
    "end",
    "when enter is pressed in the text box 3 + 4",
    '    say "entered " the text in the text box "7"',
    '    clear',
    '    draw button "A" at 100, 100',
    '    draw button "A" at -100, -100',
    "end",
  ].join("\n");
  for (const engine of ENGINES) {
    const said = [];
    const app = run(source, (line) => said.push(line), { engine });
    app.send("click", [5, 5]); // the box, which is on top
    app.send("type", ["ok"]);
    app.send("key", ["enter"]);
    app.send("type", ["more"]); // its box is gone, and the focus with it
    app.send("click", [105, 105]);
    app.send("click", [-95, -95]);
    app.send("click", [5, 5]);
    assert.deepEqual(said, ["entered ok", "A", "A"], engine);
  }
});

// ---------- fixing ----------

test("suggestedFix puts a misspelled name or a symbol from another language right, and only where the code has it", () => {
  const fixOf = (source) => {
    let p = check(source).find((q) => q.kind === "error" || q.kind === "fails");
    if (!p) {
      try {
        run(source, () => {});
      } catch (err) {
        p = { line: err.line, col: err.col, message: err.reason };
      }
    }
    return suggestedFix(source, { line: p.line, col: p.col, reason: p.message });
  };
  assert.deepEqual(fixOf("set total to 1\nsay totl"), { line: 2, col: 5, length: 4, text: "total" });
  assert.deepEqual(fixOf("set Total to 1\nsay TOTL"), { line: 2, col: 5, length: 4, text: "total" }); // whatever the capitals
  assert.deepEqual(fixOf('sya "hi"'), { line: 1, col: 1, length: 3, text: "say" });
  assert.deepEqual(fixOf("to greet\n    say 1\nend\ngret()"), { line: 4, col: 1, length: 4, text: "greet" });
  assert.deepEqual(fixOf('set pet to record with name "Rex"\nsay nmae of pet'), { line: 2, col: 5, length: 4, text: "name" }); // found only by running
  assert.deepEqual(fixOf("if 3 > 2\n    say 1\nend"), { line: 1, col: 6, length: 1, text: "is greater than" });
  assert.deepEqual(fixOf("if 3 >= 2\n    say 1\nend"), { line: 1, col: 6, length: 2, text: "is at least" });
  assert.deepEqual(fixOf("if 3 != 2\n    say 1\nend"), { line: 1, col: 6, length: 2, text: "is not" });
  assert.equal(fixOf("set x = 5"), null); // set, or is? Only the person knows
  assert.equal(suggestedFix("say totals", { line: 1, col: 5, reason: "'totl' has no value yet. Did you mean 'total'?" }), null); // not what the code has there
  assert.equal(suggestedFix("say x", { line: 3, col: 1, reason: "'x' has no value yet. Did you mean 'y'?" }), null); // no such line
});

// ---------- pictures from files ----------

// Small PNGs and BMPs made by picture-cases.js: every PNG colour type at every bit depth, interlaced or not,
// with every filter and every kind of compressed block, and transparency where the type has it; BMPs of every
// bit count, header and mask. The pixels each must come out as are worked out there, apart from the decoder.
test("draw picture draws PNGs of every colour type and depth, and BMPs, as they are, on all three engines", () => {
  const cases = [...pngCases(1), ...pngCases(2), ...bmpCases(1)];
  const files = Object.fromEntries(cases.map((c, i) => [`c${i}.${c.bytes[0] === 137 ? "png" : "bmp"}`, c.bytes]));
  const source = Object.keys(files).map((name, i) => `draw picture "${name}" at ${i}, 0 - ${i}\nset b to read bytes "${name}"\ndraw picture b at 0, 0 size 2.5 by 1 / 3`).join("\n");
  for (const engine of ENGINES) {
    const drawn = [];
    run(source, () => {}, { engine, disk: memoryDisk(files), draw: (d) => drawn.push(d) });
    assert.equal(drawn.length, 2 * cases.length, engine);
    cases.forEach((c, i) => {
      const image = { width: c.width, height: c.height, pixels: c.pixels };
      assert.deepEqual(drawn[2 * i], { shape: "picture", x: i, y: 0 - i, width: c.width, height: c.height, image }, `${engine}: case ${i}`);
      assert.deepEqual(drawn[2 * i + 1], { shape: "picture", x: 0, y: 0, width: 2.5, height: 0.33, image }, `${engine}: case ${i}, from its bytes`);
      assert.equal(drawn[2 * i].image, drawn[2 * i + 1].image, "a picture drawn again is the same image"); // so a page draws it from one canvas
    });
  }
});

// Each broken file must stop at the same mistake on every engine: the ones broken by hand at the one each
// names, and the ones cut short or with a byte changed at whatever it is.
test("a broken picture, or a file that isn't one, is a mistake that says what's wrong, the same on all three engines", () => {
  const fails = (source, files, engine) => error(source, { engine, disk: memoryDisk(files) }).message;
  for (const [bytes, says] of handmadeBroken()) {
    for (const engine of ENGINES) {
      assert.equal(fails('draw picture "x.png" at 0, 0', { "x.png": bytes }, engine), `line 1: 'x.png' ${says}`, `${engine}: ${says}`);
      const plural = says.replace(/^is /, "are ").replace(/^isn't /, "aren't ");
      assert.equal(fails('draw picture read bytes "x.png" at 0, 0', { "x.png": bytes }, engine), `line 1: these bytes ${plural}`, `${engine}: ${says}`);
    }
  }
  const broken = brokenPictures(1);
  const reasons = new Set();
  broken.forEach((bytes, i) => {
    const said = ENGINES.map((engine) => {
      try {
        run('draw picture "b" at 0, 0', () => {}, { engine, disk: memoryDisk({ b: bytes }) });
        return "drawn";
      } catch (err) {
        if (!(err instanceof FolioError)) throw err;
        return err.message;
      }
    });
    assert.deepEqual(said, [said[0], said[0], said[0]], `broken picture ${i}`);
    reasons.add(said[0].replace(/^line 1: 'b' /, ""));
  });
  assert.ok(reasons.size >= 7, [...reasons].join("\n")); // most ways of being broken, and some that still draw
});

test("draw picture reads a file as read bytes does, and keeps picture a name", () => {
  const png = pngCases(1)[0];
  const disk = { "cat.png": png.bytes };
  const drawn = (source) => {
    const made = [];
    run(source, () => {}, { disk: memoryDisk(disk), draw: (d) => made.push(d) });
    return made.map((d) => (d.shape === "picture" ? `picture ${d.x},${d.y} ${d.width}x${d.height}` : `${d.shape} ${d.text}`));
  };
  assert.deepEqual(drawn('draw picture "cat" + ".png" at 1, 2'), [`picture 1,2 ${png.width}x${png.height}`]);
  assert.deepEqual(drawn('draw picture item 1 of (list of "cat.png") at 1, 2 size 3 by 4'), ["picture 1,2 3x4"]);
  assert.deepEqual(drawn('draw picture (read bytes "cat.png") at 1, 2'), [`picture 1,2 ${png.width}x${png.height}`]); // a bracket with a space before it
  assert.deepEqual(drawn('set picture to "hi"\ndraw picture at 0, 0'), ["text hi"]); // `picture` alone is a name, as it was
  assert.deepEqual(drawn('set sprite to record with picture "cat"\ndraw picture of sprite at 0, 0'), ["text cat"]);
  assert.deepEqual(drawn("to picture with n\n    return n * 2\nend\ndraw picture(4) at 0, 0"), ["text 8"]);
  assert.deepEqual(drawn('set picture to 2\ndraw picture + 1 at 0, 0\ndraw picture is 2 at 0, 0'), ["text 3", "text yes"]);
  // a file that can't be read is the mistake reading it would be
  assert.equal(error('draw picture "dog.png" at 0, 0', { disk: memoryDisk(disk) }).message, "line 1: there is no file called 'dog.png'");
  const refusing = { read: () => { throw new Error("this program isn't allowed to read files (start it with --allow-read)"); } };
  assert.equal(error('draw picture "cat.png" at 0, 0', { disk: refusing }).message, "line 1: can't read 'cat.png': this program isn't allowed to read files (start it with --allow-read)");
  // and tidying and the compiler written in Folio read it as the parser does
  const folio = folioCompiler(COMPILER);
  for (const source of ['draw picture "cat.png" at 1, 2 size 3 by 4', 'draw picture  (read bytes "cat.png")  at 1, 2', "set picture to 2\ndraw picture + 1 at 0, 0"]) {
    assert.deepEqual(compiled(folio, source), compiled(compileToJs, source), source);
    assert.equal(format(source), `${source.replace(/ {2}/g, " ")}\n`, source);
  }
});

// Sending: `send` and `read ... with headers` go through the disk the program is given, on every engine, as
// { address, data, headers }; a run handed over to the VM part way gets the replies it had, and sends nothing twice
test("send and read with headers go through the disk on every engine, and a hand-over to the VM sends nothing twice", () => {
  const source = 'set h to dictionary where "Authorization" is "Bearer t"\nset first to send (record with a 1) to "https://api.test/one"\nto deep with n\n    if n is 0\n        return send "two" to "https://api.test/two" with headers h\n    end\n    return deep(n - 1)\nend\nsay deep(5000)\nsay first\nsay json from read "https://api.test/one" with headers h';
  for (const engine of ENGINES) {
    const disk = memoryDisk({ "https://api.test/one": '{"ok":1}', "https://api.test/two": "fine" });
    const said = [];
    run(source, (line) => said.push(line), { engine, disk });
    assert.deepEqual(said, ["fine", '{"ok":1}', '(dictionary where "ok" is 1)'], engine);
    assert.deepEqual(disk.sent, [
      { address: "https://api.test/one", data: '{"a":1}', headers: [["Content-Type", "application/json"]] },
      { address: "https://api.test/two", data: "two", headers: [["Content-Type", "text/plain; charset=utf-8"], ["Authorization", "Bearer t"]] },
    ], engine);
  }
});

// Checkboxes, text areas and lists (DESIGN §40): a click ticks a checkbox or chooses a list's item and goes to
// their handlers, a text area takes lines, the arrows move a list's choice and keep it in view, a wheel scrolls
// the list under it, and all of it comes through a move to the VM, the same on all three engines
const CONTROLS = "set fruits to list of \"apple\", \"banana\", \"cherry\", \"date\", \"elderberry\", \"fig\", \"grape\", \"kiwi\"\nto show\n    clear\n    draw checkbox \"Dark\" at -200, 200\n    draw text area \"Notes\" at -200, 50 size 250 by 100\n    draw list \"Fruits\" showing fruits at 100, 0 size 150 by 96\n    draw button \"Save\" at -200, 0\n    draw button \"Deep\" at -100, 0\nend\nto deep with n\n    if n is 0\n        return 0\n    end\n    return deep(n - 1)\nend\nshow()\ntick the checkbox \"Dark\"\nsay \"at the start \" the checkbox \"Dark\" is ticked \" \" the choice in the list \"Fruits\"\nwhen the checkbox \"Dark\" is clicked\n    say \"dark \" the checkbox \"Dark\" is ticked \" \" the checkbox \"Dark\" is not ticked\n    show()\nend\nwhen an item is chosen in the list \"Fruits\" with fruit\n    say \"chose \" fruit \" \" the choice in the list \"Fruits\"\n    show()\nend\nwhen the button \"Save\" is clicked\n    say \"notes [\" the text in the text area \"Notes\" \"]\"\n    clear the text area \"Notes\"\nend\nwhen the button \"Deep\" is clicked\n    say \"deep \" deep(5000)\nend\nwhen the mouse is clicked with x and y\n    say \"click \" x \" \" y\nend\nwhen a key is pressed with key\n    say \"key \" key\nend";
const CONTROL_EVENTS = [["click",[-195,205]],["click",[-150,100]],["type",["Hello"]],["key",["enter"]],["type",["world"]],["key",["backspace"]],["click",[110,90]],["key",["down"]],["click",[-95,15]],["key",["down"]],["key",["down"]],["key",["down"]],["scroll",[110,50,10]],["scroll",[0,-200,3]],["key",["up"]],["key",["x"]],["click",[-195,15]],["click",[110,2]],["click",[0,-200]],["key",["y"]],["click",[-150,100]],["key",["enter"]],["key",["enter"]],["type",["z"]]];

test("checkboxes, text areas and lists take their clicks, keys and wheel, through a move to the VM, on all three engines", () => {
  const drawings = [];
  for (const engine of ENGINES) {
    const said = [];
    const drawn = [];
    const app = run(CONTROLS, (line) => said.push(line), { engine, draw: (d) => drawn.push(d) });
    assert.deepEqual(app.waits.slice(0, 2), [{ event: "checkbox", label: "Dark" }, { event: "choice", label: "Fruits" }], engine);
    for (const [event, inputs] of CONTROL_EVENTS) app.send(event, inputs);
    assert.deepEqual(said, ["at the start yes nothing","dark no yes","chose apple apple","chose banana banana","deep 0","chose cherry cherry","chose date date","chose elderberry elderberry","chose date date","notes [Hello\nworl]","chose grape grape","click 0 -200","key y"], engine);
    drawings.push(drawn);
  }
  assert.deepEqual(drawings[1], drawings[0]);
  assert.deepEqual(drawings[2], drawings[0]);
  assert.deepEqual(drawings[0].filter((d) => d.shape === "list" || d.shape === "checkbox" || d.shape === "textarea").slice(0, 3), [
    { shape: "checkbox", label: "Dark", ticked: false, x: -200, y: 200, width: 68, height: 20, color: "#4f8ff7" },
    { shape: "textarea", label: "Notes", text: "", focused: false, cursor: 0, anchor: 0, left: 0, top: 0, x: -200, y: 50, width: 250, height: 100, color: "#4f8ff7" },
    { shape: "list", label: "Fruits", items: ["apple", "banana", "cherry", "date", "elderberry", "fig", "grape", "kiwi"], chosen: -1, top: 0, focused: false,
      x: 100, y: 0, width: 150, height: 96, color: "#4f8ff7" },
  ]);
});

test("a list's and a text area's sizes, and what they need", () => {
  const drawn = [];
  run('draw list "L" showing (list of 1, "two", yes) at 0, 0\ndraw text area "T" at 0, 0', () => {}, { draw: (d) => drawn.push(d) });
  assert.deepEqual(drawn.map((d) => [d.shape, d.items, d.width, d.height]), [["list", ["1", "two", "yes"], 200, 144], ["textarea", undefined, 300, 120]]);
  for (const [source, message] of [
    ['draw list "L" showing 5 at 0, 0', "line 1: 'draw list ... showing' needs a list, not a number"],
    ['draw list "L" showing (list of 1) at 0, 0 size 0 by 10', "line 1: a list's size is a number above 0, not 0"],
    ['draw text area "T" at 0, "x"', "line 1: 'draw text area' needs numbers, not text"],
    ['say the checkbox "x"', "line 1: expected 'is' but found the end of the code"],
  ]) {
    for (const engine of ENGINES) assert.throws(() => run(source, () => {}, { engine }), { message }, `${engine}: ${source}`);
  }
});

// Editing what's typed (DESIGN §41): a click puts the cursor between the letters it's nearest, a letter
// every 10 across from the first in view; the arrows, Home and End move it and select with Shift; what's
// selected is replaced by what's typed, taken off by Backspace, Delete or Ctrl+X, and Ctrl+A selects it all.
// A text area's up and down go between lines, and a drag from a click selects. With nothing focused, a key's
// Shift is dropped and a key with Ctrl goes nowhere. A text box shows from its 9th letter once 26 are typed.
const EDITOR = "draw text box \"Name\" at -200, 100\ndraw text area \"Notes\" at -200, -100 size 200 by 68\ndraw button \"Show\" at 100, 100\ndraw button \"Deep\" at 100, 50\nto deep with n\n    if n is 0\n        return the text in the text area \"Notes\"\n    end\n    return deep(n - 1)\nend\nwhen the button \"Show\" is clicked\n    say \"[\" + the text in the text box \"Name\" + \"] [\" + the text in the text area \"Notes\" + \"]\"\nend\nwhen the button \"Deep\" is clicked\n    say \"deep \" + deep(5000)\nend\nwhen a key is pressed with key\n    say \"key \" + key\nend\nwhen enter is pressed in the text box \"Name\" with words\n    say \"enter \" + words\nend";
const EDIT_EVENTS = ["key shift+left","key ctrl+a","click -150 110","type Hello world","key left","key left","key left","key left","key left","key shift+left","key shift+left","key shift+left","key shift+left","key shift+left","key shift+left","type Big ","click 100 110","key home","key shift+end","key ctrl+x","type abcdefghijklmnopqrstuvwxyz","click -162 110","type _","key delete","click 100 110","key ctrl+a","key backspace","type xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","key enter","key right","key shift+home","key ctrl+c","key ctrl+v","type ab","click 100 110","click -190 -40","type one\ntwo\nthree\nfour","key up","key up","key shift+up","type !","click 100 110","key enter","key end","key shift+right","key shift+down","type ?","click 100 110","click -170 -60","drag -140 -80","drag -120 -80","type <>","click 100 110","click 105 60","key down","key down","key end","type Z","key up","key up","key up","key up","key home","key delete","click 100 110","click 0 -200","key shift+down","key ctrl+z","key up","click -190 -40","key ctrl+a","type 1\n2\n3\n4\n5","key up","key up","key up","click 100 110"];

test("the cursor moves, selects and edits in text boxes and text areas, through a move to the VM, on all three engines", () => {
  const drawings = [];
  for (const engine of ENGINES) {
    const said = [];
    const drawn = [];
    const app = run(EDITOR, (line) => said.push(line), { engine, draw: (d) => drawn.push(d) });
    for (const event of EDIT_EVENTS) {
      const [what, rest] = [event.slice(0, event.indexOf(" ")), event.slice(event.indexOf(" ") + 1)];
      app.send(what, what === "key" || what === "type" ? [rest] : rest.split(" ").map(Number));
    }
    assert.deepEqual(said, ["key left","[Big world] []","[abcdefghijk_mnopqrstuvwxyz] []","enter xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","[ab] []","[ab] [one!\nthree\nfour]","[ab] [one!\n?four]","[ab] [one!\n?f<>]","deep one!\n?f<>","[ab] [ne!\n?f<>Z]","key down","key up","[ab] [1\n2\n3\n4\n5]"], engine);
    assert.deepEqual(drawn.filter((d) => d.textbox === "Name" && d.left === 8)[0],
      { textbox: "Name", text: "abcdefghijklmnopqrstuvwxyz", focused: true, cursor: 26, anchor: 26, left: 8, top: 0 }, engine);
    assert.deepEqual(drawn.filter((d) => d.textbox === "Notes").slice(-2).map(({ cursor, anchor, top }) => [cursor, anchor, top]), [[5, 5, 2], [3, 3, 1]], engine);
    drawings.push(drawn);
  }
  assert.deepEqual(drawings[1], drawings[0]);
  assert.deepEqual(drawings[2], drawings[0]);
});

// Dropdowns and sliders (DESIGN §42): a click opens a dropdown, and one on an item below it chooses that item;
// any click while it's open closes it and does nothing else; the arrows choose, Enter and Space open it and
// Escape closes it, and the wheel scrolls its items. A slider moves to a click and a drag from it, and with the
// arrows, Home and End, a whole number in its range, which `set the slider` is kept to as well.
const CONTROLS_MORE = "set sizes to list of \"small\", \"medium\", \"large\", \"huge\", \"giant\", \"titanic\", \"cosmic\"\nto show\n    clear\n    draw dropdown \"Size\" showing sizes at -200, 150\n    draw slider \"Volume\" from 0 to 10 at -200, 50\n    draw button \"Show\" at 100, 150\n    draw button \"Deep\" at 100, 100\nend\nto deep with n\n    if n is 0\n        return the value of the slider \"Volume\"\n    end\n    return deep(n - 1)\nend\nshow()\nset the slider \"Volume\" to 7\nsay \"start \" (the value of the slider \"Volume\") \" \" (the choice in the dropdown \"Size\")\nwhen an item is chosen in the dropdown \"Size\" with size\n    say \"size \" size \" \" the choice in the dropdown \"Size\"\n    show()\nend\nwhen the slider \"Volume\" is moved with v\n    say \"volume \" v \" \" the value of the slider \"Volume\"\n    show()\nend\nwhen the button \"Show\" is clicked\n    say \"show \" (the value of the slider \"Volume\") \" \" (the choice in the dropdown \"Size\")\nend\nwhen the button \"Deep\" is clicked\n    say \"deep \" deep(5000)\n    set the slider \"Volume\" to 99\n    say \"set \" the value of the slider \"Volume\"\nend\nwhen a key is pressed with key\n    say \"key \" key\nend\nwhen the mouse is clicked with x and y\n    say \"click \" x \" \" y\nend";
const CONTROL_MORE_EVENTS = ["click -150 160","click -150 140","key down","key enter","key escape","key space","scroll -150 100 3","click -150 10","click -150 160","click 0 0","click 0 0","click -100 60","drag -10 60","drag 300 60","key left","key home","key end","key right","key x","key shift+left","click 110 160","click 110 110","key left","click 110 160","click -150 160","key up","key up","click -150 175","key down","click 0 -200","key down"];

test("dropdowns and sliders take their clicks, drags, keys and wheel, through a move to the VM, on all three engines", () => {
  const drawings = [];
  for (const engine of ENGINES) {
    const said = [];
    const drawn = [];
    const app = run(CONTROLS_MORE, (line) => said.push(line), { engine, draw: (d) => drawn.push(d) });
    assert.deepEqual(app.waits.slice(0, 2), [{ event: "choice", label: "Size" }, { event: "slider", label: "Volume" }], engine);
    for (const event of CONTROL_MORE_EVENTS) {
      const [what, rest] = [event.slice(0, event.indexOf(" ")), event.slice(event.indexOf(" ") + 1)];
      app.send(what, what === "key" || what === "type" ? [rest] : rest.split(" ").map(Number));
    }
    assert.deepEqual(said, ["start 7 nothing","size small small","size medium medium","size cosmic cosmic","click 0 0","volume 5 5","volume 10 10","volume 9 9","volume 0 0","volume 10 10","volume 9 9","show 9 cosmic","deep 9","set 10","volume 9 9","show 9 cosmic","size titanic titanic","size giant giant","size titanic titanic","click 0 -200","key down"], engine);
    drawings.push(drawn);
  }
  assert.deepEqual(drawings[1], drawings[0]);
  assert.deepEqual(drawings[2], drawings[0]);
  assert.deepEqual(drawings[0].slice(1, 3), [
    { shape: "dropdown", label: "Size", items: ["small", "medium", "large", "huge", "giant", "titanic", "cosmic"], chosen: -1, top: 0, open: false, focused: false,
      x: -200, y: 150, width: 200, height: 30, color: "#4f8ff7" },
    { shape: "slider", label: "Volume", value: 0, from: 0, to: 10, focused: false, x: -200, y: 50, width: 200, height: 20, color: "#4f8ff7" },
  ]);
});

// page.folio (DESIGN §145): a program shows a page by writing it to "<page>", and what's done on it comes back to
// `when the page is used`, as the playground's frame sends it: a dictionary, with every field's value in it
const TO_DO = `use "page.folio" as page
set todos to list of "Feed the cat"
to view
    set p to page's new("To do")
    page's text_box(p, "new", "What needs doing?")
    page's checkbox(p, "soon", "Soon")
    page's button(p, "add", "Add")
    page's start_list(p)
    for each t in todos
        page's list_item(p, t)
    end
    page's end_list(p)
    page's show(p)
end
when the page is used with what
    set fields to item "values" of what
    say item "type" of what " " item "name" of what " " item "value" of what " " item "soon" of fields
    if item "name" of what is "add"
        add item "new" of fields to todos
        view()
    end
end
view()`;

test("a page.folio page is shown, used and shown again, on all three engines", () => {
  const event = (type, name, value, values) => [new Map([["type", type], ["name", name], ["value", value], ["values", new Map(Object.entries(values))]])];
  for (const engine of ENGINES) {
    const said = [];
    const disk = memoryDisk();
    const app = run(TO_DO, (line) => said.push(line), { engine, disk, files: (name) => (name === "page.folio" ? tool(name) : undefined) });
    assert.deepEqual(app.waits, [{ event: "page" }], engine);
    assert.match(disk.files.get("<page>"), /<ul>\n<li>Feed the cat<\/li>\n<\/ul>/, engine);
    app.send("page", event("change", "soon", true, { new: "", soon: true }));
    app.send("page", event("change", "new", "Walk <the> dog", { new: "Walk <the> dog", soon: true }));
    app.send("page", event("click", "add", "Add", { new: "Walk <the> dog", soon: false }));
    assert.deepEqual(said, ["change soon yes yes", "change new Walk <the> dog yes", "click add Add no"], engine);
    assert.match(disk.files.get("<page>"), /<ul>\n<li>Feed the cat<\/li>\n<li>Walk &lt;the&gt; dog<\/li>\n<\/ul>/, engine);
  }
});

test("choosing a file is asking for one: nothing for no answer, and a slider's and a dropdown's mistakes", () => {
  for (const engine of ENGINES) {
    const asked = [];
    const answers = ["notes.txt", ""];
    const said = [];
    run('set f to choose a file to open\nsay "open: " + f\nset g to choose a file to save\nsay g\nset choose to 3\nsay choose', (line) => said.push(line),
      { engine, ask: (question) => (asked.push(question), answers.shift()) });
    assert.deepEqual([asked, said], [["Which file to open?", "Which file to save?"], ["open: notes.txt", "nothing", "3"]], engine);
    for (const [source, message] of [
      ['draw dropdown "D" showing 5 at 0, 0', "line 1: 'draw dropdown ... showing' needs a list, not a number"],
      ['draw slider "S" from 0 to "x" at 0, 0', "line 1: 'draw slider' needs numbers, not text"],
      ['set the slider "S" to "loud"', "line 1: 'set the slider' needs a number, not text"],
      ['when the slider "S" is moved with a, b\n    say a\nend', "line 1: 'when the slider is moved' gives 1 value, so name one input or none, not 2"],
    ]) {
      assert.throws(() => run(source, () => {}, { engine }), { message }, `${engine}: ${source}`);
    }
  }
  const drawn = [];
  run('set the slider "S" to 70.6\ndraw slider "S" from 10.4 to -5 at 0, 0\nsay the value of the slider "S"\nsay the value of the slider "T"', () => {}, { draw: (d) => drawn.push(d) });
  assert.deepEqual(drawn, [{ shape: "slider", label: "S", value: 10, from: 10, to: -5, focused: false, x: 0, y: 0, width: 200, height: 20, color: "#4f8ff7" }]);
});

// learn.html's lessons (learn-lessons.js): each program runs on every engine and says the same on all of them,
// with the answers a lesson types when it asks; one that fails on purpose fails with the mistake it means to
// show, the rest with none; and the drawing lesson draws
test("every lesson on the Learn page runs, and says the same on every engine", async () => {
  const { LESSONS } = await import("./learn-lessons.js");
  assert.ok(LESSONS.length >= 10);
  for (const lesson of LESSONS) {
    const seen = ENGINES.map((engine) => {
      const said = [];
      const answers = [...(lesson.answers ?? [])];
      let drew = 0;
      let mistake = null;
      try {
        run(lesson.code, (line) => said.push(line), { engine, ask: () => answers.shift(), draw: () => drew++ });
      } catch (err) {
        mistake = err.message;
      }
      return { said, drew, mistake };
    });
    for (const other of seen.slice(1)) assert.deepEqual(other, seen[0], lesson.title);
    const { said, drew, mistake } = seen[0];
    if (lesson.fails) assert.ok(mistake?.includes(lesson.fails), `${lesson.title}: ${mistake}`);
    else assert.equal(mistake, null, lesson.title);
    if (lesson.draws) assert.ok(drew > 0, lesson.title);
    else assert.ok(said.length > 0, lesson.title);
    for (const key of ["title", "intro", "code", "try"]) assert.equal(typeof lesson[key], "string", `${lesson.title}: ${key}`);
  }
});

