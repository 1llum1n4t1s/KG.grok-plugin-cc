import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseArgs, splitRawArgumentString } from "../plugins/grok/scripts/lib/args.mjs";
process.env.GROK_PLUGIN_LANGUAGE = "en";
const CONFIG = {
    valueOptions: ["model", "limit"],
    booleanOptions: ["wait", "write"],
    aliasMap: { m: "model", w: "wait", cwd: "model" }
};
describe("parseArgs", () => {
    it("refuses a following option or blank text as a value, but keeps the = form", () => {
        for (const argv of [["--model", "--write", "fix"], ["-m", "--write"], ["--model", " "], ["--model= "]]) {
            assert.throws(() => parseArgs(argv, CONFIG), /Missing value for/, argv.join(" "));
        }
        assert.deepStrictEqual(parseArgs(["--model=--x"], CONFIG), { options: { model: "--x" }, positionals: [] });
    });
    describe("positionals", () => {
        it("an empty argument list", () => {
            assert.deepStrictEqual(parseArgs([], CONFIG), { options: {}, positionals: [] });
        });
        it("a bare word", () => {
            assert.deepStrictEqual(parseArgs(["focus"], CONFIG), { options: {}, positionals: ["focus"] });
        });
        it("a lone dash", () => {
            assert.deepStrictEqual(parseArgs(["-"], CONFIG), { options: {}, positionals: ["-"] });
        });
        it("a bare word between two flags", () => {
            assert.deepStrictEqual(parseArgs(["--wait", "focus", "--write"], CONFIG), {
                options: { wait: true, write: true },
                positionals: ["focus"]
            });
        });
        it("no config at all", () => {
            assert.deepStrictEqual(parseArgs(["--wait", "focus"]), { options: {}, positionals: ["--wait", "focus"] });
        });
    });
    describe("long boolean options", () => {
        it("a flag without a value", () => {
            assert.deepStrictEqual(parseArgs(["--wait"], CONFIG).options, { wait: true });
        });
        it("a flag set to false inline", () => {
            assert.deepStrictEqual(parseArgs(["--wait=false"], CONFIG).options, { wait: false });
        });
        it("a flag set to true inline", () => {
            assert.deepStrictEqual(parseArgs(["--wait=true"], CONFIG).options, { wait: true });
        });
        it("a flag set to any other inline text", () => {
            assert.throws(() => parseArgs(["--wait=no"], CONFIG), /--wait/);
        });
        it("a flag given through a long alias", () => {
            assert.deepStrictEqual(parseArgs(["--w"], CONFIG).options, { wait: true });
        });
        it("a flag that does not consume the next word", () => {
            assert.deepStrictEqual(parseArgs(["--wait", "false"], CONFIG), {
                options: { wait: true },
                positionals: ["false"]
            });
        });
    });
    describe("long value options", () => {
        it("a value in the next word", () => {
            assert.deepStrictEqual(parseArgs(["--model", "grok-4"], CONFIG), { options: { model: "grok-4" }, positionals: [] });
        });
        it("a value inline", () => {
            assert.deepStrictEqual(parseArgs(["--model=grok-4"], CONFIG).options, { model: "grok-4" });
        });
        it("an inline value that contains an equals sign", () => {
            assert.deepStrictEqual(parseArgs(["--model=a=b"], CONFIG).options, { model: "a=b" });
        });
        it("an empty inline value", () => {
            assert.throws(() => parseArgs(["--model="], CONFIG), /--model/);
        });
        it("an empty word as the value", () => {
            assert.throws(() => parseArgs(["--model", ""], CONFIG), /--model/);
        });
        it("a value that looks like a flag", () => {
            assert.throws(() => parseArgs(["--model", "--wait"], CONFIG), /Missing value for --model/);
        });
        it("a negative number as the value", () => {
            assert.deepStrictEqual(parseArgs(["--limit", "-5"], CONFIG).options, { limit: "-5" });
        });
        it("a value given through a long alias", () => {
            assert.deepStrictEqual(parseArgs(["--cwd", "dir"], CONFIG).options, { model: "dir" });
        });
        it("a repeated option keeps the last value", () => {
            assert.deepStrictEqual(parseArgs(["--model", "a", "--model", "b"], CONFIG).options, { model: "b" });
        });
        it("a list option keeps every value in order", () => {
            assert.deepStrictEqual(parseArgs(["--image", "a.png", "--image=b c.png", "text", "--image", "d.png"], { listOptions: ["image"], stopAtFirstPositional: true }), {
                options: { image: ["a.png", "b c.png"] }, positionals: ["text", "--image", "d.png"]
            });
        });
        it("no value after the option", () => {
            assert.throws(() => parseArgs(["--model"], CONFIG), new Error("Missing value for --model"));
        });
        it("no value after an aliased option names the typed alias", () => {
            assert.throws(() => parseArgs(["--cwd"], CONFIG), new Error("Missing value for --cwd"));
        });
    });
    describe("short options", () => {
        it("a boolean flag", () => {
            assert.deepStrictEqual(parseArgs(["-w"], CONFIG).options, { wait: true });
        });
        it("a boolean flag named directly", () => {
            assert.deepStrictEqual(parseArgs(["-x"], { booleanOptions: ["x"] }).options, { x: true });
        });
        it("a value in the next word", () => {
            assert.deepStrictEqual(parseArgs(["-m", "grok-4"], CONFIG), { options: { model: "grok-4" }, positionals: [] });
        });
        it("no value after the option", () => {
            assert.throws(() => parseArgs(["-m"], CONFIG), new Error("Missing value for -m"));
        });
        it("an unknown flag is kept as a word", () => {
            assert.deepStrictEqual(parseArgs(["-z", "--wait"], CONFIG), { options: { wait: true }, positionals: ["-z"] });
        });
    });
    describe("unknown long options", () => {
        it("an unknown flag among known flags", () => {
            assert.deepStrictEqual(parseArgs(["--wait", "--unknown", "--write"], CONFIG), {
                options: { wait: true, write: true },
                positionals: ["--unknown"]
            });
        });
        it("an unknown flag with an inline value", () => {
            assert.deepStrictEqual(parseArgs(["--unknown=1"], CONFIG), { options: {}, positionals: ["--unknown=1"] });
        });
    });
    describe("the double-dash terminator", () => {
        it("flags after the terminator", () => {
            assert.deepStrictEqual(parseArgs(["--wait", "--", "--write", "-w", "text"], CONFIG), {
                options: { wait: true },
                positionals: ["--write", "-w", "text"]
            });
        });
        it("a second terminator after the first", () => {
            assert.deepStrictEqual(parseArgs(["--", "--", "x"], CONFIG).positionals, ["--", "x"]);
        });
        it("a terminator with nothing after it", () => {
            assert.deepStrictEqual(parseArgs(["--"], CONFIG), { options: {}, positionals: [] });
        });
    });
    describe("stopAtFirstPositional", () => {
        const STOP = { ...CONFIG, stopAtFirstPositional: true };
        it("a known flag inside the body", () => {
            assert.deepStrictEqual(parseArgs(["fix", "--write"], STOP), { options: {}, positionals: ["fix", "--write"] });
        });
        it("a value option inside the body", () => {
            assert.deepStrictEqual(parseArgs(["fix", "--model", "x"], STOP).positionals, ["fix", "--model", "x"]);
        });
        it("flags before the body", () => {
            assert.deepStrictEqual(parseArgs(["--wait", "-m", "grok-4", "fix", "--write"], STOP), {
                options: { wait: true, model: "grok-4" },
                positionals: ["fix", "--write"]
            });
        });
        it("an unknown long flag starts the body", () => {
            assert.deepStrictEqual(parseArgs(["--unknown", "--write"], STOP), { options: {}, positionals: ["--unknown", "--write"] });
        });
        it("an unknown short flag starts the body", () => {
            assert.deepStrictEqual(parseArgs(["-z", "--write"], STOP), { options: {}, positionals: ["-z", "--write"] });
        });
        it("a lone dash starts the body", () => {
            assert.deepStrictEqual(parseArgs(["-", "--write"], STOP), { options: {}, positionals: ["-", "--write"] });
        });
        it("a terminator before the body", () => {
            assert.deepStrictEqual(parseArgs(["--", "--write"], STOP), { options: {}, positionals: ["--write"] });
        });
        it("a terminator inside the body is kept", () => {
            assert.deepStrictEqual(parseArgs(["fix", "--", "x"], STOP).positionals, ["fix", "--", "x"]);
        });
        it("a missing value before the body", () => {
            assert.throws(() => parseArgs(["--model"], STOP), new Error("Missing value for --model"));
        });
    });
});
describe("splitRawArgumentString", () => {
    describe("leading UNC backslashes", () => {
        it("are kept at the start of a word, after = and after an opening quote", () => {
            const unc = String.raw `\\server\share`;
            for (const [raw, expected] of [
                [String.raw `--cwd=\\server\share`, [`--cwd=${unc}`]],
                [String.raw `\\server\share x`, [unc, "x"]],
                [String.raw `--cwd "\\server\share"`, ["--cwd", unc]],
                [String.raw `--cwd='\\server\share'`, [`--cwd=${unc}`]]
            ])
                assert.deepStrictEqual(splitRawArgumentString(raw), expected, raw);
        });
        it("other escapes are unchanged", () => {
            assert.deepStrictEqual(splitRawArgumentString(String.raw `a\\b`), [String.raw `a\b`]);
            assert.deepStrictEqual(splitRawArgumentString(String.raw `\\ x`), ["\\", "x"]);
            assert.deepStrictEqual(splitRawArgumentString(String.raw `"\\"`), ["\\"]);
            assert.deepStrictEqual(splitRawArgumentString(String.raw `\\\x`), [String.raw `\\x`]);
        });
    });
    describe("whitespace", () => {
        it("an empty string", () => {
            assert.deepStrictEqual(splitRawArgumentString(""), []);
        });
        it("only whitespace", () => {
            assert.deepStrictEqual(splitRawArgumentString(" \t\n "), []);
        });
        it("one word", () => {
            assert.deepStrictEqual(splitRawArgumentString("one"), ["one"]);
        });
        it("words separated by runs of spaces, tabs and newlines", () => {
            assert.deepStrictEqual(splitRawArgumentString("  one \t two\n\nthree  "), ["one", "two", "three"]);
        });
        it("non-ASCII words", () => {
            assert.deepStrictEqual(splitRawArgumentString("日本語 テスト\u3000です"), ["日本語", "テスト", "です"]);
        });
    });
    describe("quotes", () => {
        it("a double-quoted phrase", () => {
            assert.deepStrictEqual(splitRawArgumentString('--focus "review this path"'), ["--focus", "review this path"]);
        });
        it("a single-quoted phrase", () => {
            assert.deepStrictEqual(splitRawArgumentString("--focus 'review this path'"), ["--focus", "review this path"]);
        });
        it("a quote of the other kind inside a quoted phrase", () => {
            assert.deepStrictEqual(splitRawArgumentString(`"it's" 'say "hi"'`), ["it's", 'say "hi"']);
        });
        it("a quoted phrase glued to plain text", () => {
            assert.deepStrictEqual(splitRawArgumentString('a"b c"d'), ["ab cd"]);
        });
        it("a quoted phrase that spans a newline", () => {
            assert.deepStrictEqual(splitRawArgumentString('"a\nb"'), ["a\nb"]);
        });
        it("a quote that is never closed", () => {
            assert.deepStrictEqual(splitRawArgumentString('"abc def'), ["abc def"]);
        });
        it("an empty pair of quotes stays as an empty argument", () => {
            assert.deepStrictEqual(splitRawArgumentString('--focus ""'), ["--focus", ""]);
            assert.deepStrictEqual(splitRawArgumentString("'' a"), ["", "a"]);
        });
    });
    describe("backslashes", () => {
        it("a Windows path", () => {
            assert.deepStrictEqual(splitRawArgumentString("C:\\Users\\IMT\\repo"), ["C:\\Users\\IMT\\repo"]);
        });
        it("an escaped backslash", () => {
            assert.deepStrictEqual(splitRawArgumentString("a\\\\b"), ["a\\b"]);
        });
        it("an escaped space", () => {
            assert.deepStrictEqual(splitRawArgumentString("two\\ three"), ["two three"]);
        });
        it("an escaped newline outside quotes", () => {
            assert.deepStrictEqual(splitRawArgumentString("a\\\nb"), ["a\nb"]);
        });
        it("an escaped double quote outside quotes", () => {
            assert.deepStrictEqual(splitRawArgumentString('say \\"hi\\"'), ["say", '"hi"']);
        });
        it("an escaped single quote outside quotes", () => {
            assert.deepStrictEqual(splitRawArgumentString("it\\'s"), ["it's"]);
        });
        it("an escaped quote of the same kind inside quotes", () => {
            assert.deepStrictEqual(splitRawArgumentString('"four\\"five"'), ['four"five']);
        });
        it("an escaped quote of the other kind inside quotes keeps its backslash", () => {
            assert.deepStrictEqual(splitRawArgumentString("\"a\\'b\""), ["a\\'b"]);
        });
        it("an escaped space inside quotes keeps its backslash", () => {
            assert.deepStrictEqual(splitRawArgumentString('"a\\ b"'), ["a\\ b"]);
        });
        it("a backslash before an ordinary letter", () => {
            assert.deepStrictEqual(splitRawArgumentString("a\\nb"), ["a\\nb"]);
        });
        it("a backslash at the end of the string", () => {
            assert.deepStrictEqual(splitRawArgumentString("a\\"), ["a\\"]);
        });
    });
});
describe("parseArgs: optional values", () => {
    const resume = { valueOptions: ["model"], booleanOptions: ["resume", "write"], optionalValues: { resume: /^task-[a-z0-9]+$/ } };
    for (const [name, argv, options, positionals] of [
        ["a matching next argument", ["--resume", "task-a1", "go"], { resume: "task-a1" }, ["go"]],
        ["an ordinary word stays in the prompt", ["--resume", "continue", "task-a1"], { resume: true }, ["continue", "task-a1"]],
        ["another option", ["--resume", "--write"], { resume: true, write: true }, []],
        ["the last argument", ["--resume"], { resume: true }, []],
        ["the inline form", ["--resume=task-a1"], { resume: "task-a1" }, []]
    ]) {
        it(name, () => assert.deepStrictEqual(parseArgs(argv, resume), { options, positionals }));
    }
    it("an empty inline value is an error, not a missing one", () => {
        assert.throws(() => parseArgs(["--resume=", "go"], resume), /--resume/);
    });
});
describe("parseArgs: empty and non-boolean values", () => {
    const config = { valueOptions: ["base"], listOptions: ["image"], booleanOptions: ["write"], aliasMap: { b: "base" } };
    for (const argv of [["--base", ""], ["--base="], ["-b", ""], ["--image", ""], ["--image="]]) {
        it(`${JSON.stringify(argv)} is a missing value`, () => assert.throws(() => parseArgs(argv, config), /--base|-b|--image/));
    }
    for (const value of ["no", "0", "", "TRUE"]) {
        it(`--write=${value} is refused`, () => assert.throws(() => parseArgs([`--write=${value}`], config), /--write/));
    }
    it("true and false are accepted", () => {
        assert.deepStrictEqual(parseArgs(["--write=true"], config).options, { write: true });
        assert.deepStrictEqual(parseArgs(["--write=false"], config).options, { write: false });
    });
});
