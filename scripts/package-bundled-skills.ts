import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { discoverAll } from "../src/lib/skills/discovery";

// .lumenlab is shared across releases. Keep built-in instructions paired
// with the code and policy that were tested together, including on rollback.
async function packageSkills() {
  const source = path.resolve(".lumenlab/skills");
  const target = path.resolve(".next/standalone/.next/bundled-skills");
  const { skills, errors, index } = await discoverAll(source);
  if (!index || !skills.length || errors.length) throw new Error("Invalid built-in skill catalogue");
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  await copyFile(path.join(source, "INDEX.md"), path.join(target, "INDEX.md"));
  for (const skill of skills) {
    const dest = path.join(target, path.relative(source, skill.baseDirectory));
    const policyPath = path.join(skill.baseDirectory, "policy.json");
    const policy = JSON.parse(await readFile(policyPath, "utf8"));
    if (policy.trust_level !== "builtin" || !policy.version || policy.version !== skill.version) {
      throw new Error(`Missing or mismatched built-in policy: ${skill.name}`);
    }
    await mkdir(dest, { recursive: true });
    await copyFile(skill.location, path.join(dest, "SKILL.md"));
    await copyFile(policyPath, path.join(dest, "policy.json"));
  }
  const packaged = await discoverAll(target);
  const versions = new Map(packaged.skills.map(s => [s.name, s.version]));
  if (versions.size !== skills.length || skills.some(s => versions.get(s.name) !== s.version)) {
    throw new Error("Standalone skill catalogue does not match source");
  }
  console.log(`[skills] ${versions.size} built-in skills verified in standalone`);
}

void packageSkills().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
