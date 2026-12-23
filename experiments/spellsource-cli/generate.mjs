// Offline by default. Refresh with a trusted SDL export from the GraphQL app role.
import { readFileSync, writeFileSync } from "node:fs";
import {
    buildSchema,
    parse,
    print,
    validate,
    TypeInfo,
    visit,
    visitWithTypeInfo,
    getNamedType,
    isScalarType,
} from "graphql";
import { fileURLToPath } from "node:url";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const read = (file) => readFileSync(file, "utf8");
const schema = buildSchema(
    read(process.argv.slice(2).find((a) => !a.startsWith("--")) || "schema.graphql"),
);
const document = parse(read("operations.graphql"));
const errors = validate(schema, document);
if (errors.length) throw new AggregateError(errors, errors.map((e) => e.message).join("\n"));

const fields = new Map(),
    scalars = new Set(),
    info = new TypeInfo(schema);
function remember(type) {
    const named = getNamedType(type);
    if (isScalarType(named) && !["ID", "String", "Boolean", "Int", "Float"].includes(named.name))
        scalars.add(named.name);
}
function add(parent, name, signature) {
    if (!fields.has(parent)) fields.set(parent, new Set());
    fields.get(parent).add(name + signature);
}
// Keep the complete input contract for the selected fields, even when a
// document omits optional input properties. Never include adjacent mutations.
visit(
    document,
    visitWithTypeInfo(info, {
        Field() {
            const field = info.getFieldDef();
            const args = field.args.map((arg) => {
                remember(arg.type);
                const type = getNamedType(arg.type);
                if (type.astNode?.kind === "InputObjectTypeDefinition") {
                    for (const member of Object.values(type.getFields())) {
                        remember(member.type);
                        add("input " + type.name, member.name, ": " + member.type);
                    }
                }
                return arg.name + ": " + arg.type;
            });
            remember(field.type);
            add(
                "type " + info.getParentType().name,
                field.name,
                (args.length ? "(" + args.join(", ") + ")" : "") + ": " + field.type,
            );
        },
    }),
);
const reduced =
    [
        ...Array.from(scalars)
            .sort()
            .map((s) => "scalar " + s),
        ...Array.from(fields.keys())
            .sort()
            .map((key) => key + " {\n  " + [...fields.get(key)].sort().join("\n  ") + "\n}"),
    ].join("\n\n") + "\n";
const commands = {};
for (const op of document.definitions) {
    const name = op.name.value.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    const variables = Object.fromEntries(
        op.variableDefinitions.map((v) => [v.variable.name.value, print(v.type)]),
    );
    const kind = op.operation;
    commands[name] = { kind, variables, document: print(op) };
}
const generated = JSON.stringify(commands, null, 2) + "\n";
if (process.argv.includes("--check")) {
    if (read("commands.json") !== generated || read("schema.graphql") !== reduced)
        throw Error("CLI schema or operation drift");
} else {
    writeFileSync("schema.graphql", reduced);
    writeFileSync("commands.json", generated);
}
