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
// PostGraphile leaves the Workshop function and JSON field undocumented.
// Keep upstream documentation when present and fill gaps for the client.
const descriptions = {
    "Query.authoringProjectById":
        "Read the selected project's current card map and base revision before preparing changes.",
    "Mutation.commitProjectPatch":
        "Commit validated JSON Patch operations against a base revision. Check applied and conflictsJson before reporting success.",
    "AuthoringRevision.cardsMap":
        "Authoring entries indexed by logical card key. Each entry contains a cardDesc.",
    "AuthoringProject.headRevisionId":
        "Use this revision ID as the expected base for edits made from this snapshot.",
    "CommitProjectPatchInput.cardsPatch":
        "Validated JSON Patch operations targeting the project card map.",
    "CommitProjectPatchResult.conflictsJson":
        "Conflicting changes that require a fresh project read and review.",
};
function add(parent, field) {
    if (!fields.has(parent)) fields.set(parent, new Map());
    const node = field.astNode;
    const description = field.description || descriptions[parent.name + "." + field.name];
    fields.get(parent).set(
        field.name,
        description
            ? {
                  ...node,
                  description: { kind: "StringValue", value: description, block: true },
              }
            : node,
    );
}
// Keep the entire input contract, plus only the selected output fields.
visit(
    document,
    visitWithTypeInfo(info, {
        Field() {
            const field = info.getFieldDef();
            for (const arg of field.args) {
                remember(arg.type);
                const type = getNamedType(arg.type);
                if (type.astNode?.kind === "InputObjectTypeDefinition") {
                    for (const member of Object.values(type.getFields())) {
                        remember(member.type);
                        add(type, member);
                    }
                }
            }
            remember(field.type);
            add(info.getParentType(), field);
        },
    }),
);
const definitions = [...scalars].sort().map((name) => schema.getType(name).astNode);
for (const [type, members] of fields) {
    // Omit interfaces whose remaining operations are outside the CLI subset.
    definitions.push({
        ...type.astNode,
        interfaces: [],
        fields: [...members.keys()].sort().map((k) => members.get(k)),
    });
}
const reduced = definitions.map(print).sort().join("\n\n") + "\n";
const subsetErrors = validate(buildSchema(reduced), document);
if (subsetErrors.length) throw new AggregateError(subsetErrors, "Invalid reduced CLI schema");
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
