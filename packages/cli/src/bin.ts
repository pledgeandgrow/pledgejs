#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { parsePort } from './parse-port';
import { COMMAND_NAMES, commandHelpText, helpText, deployOptionalNotice } from './help';
import { COMMAND_OPTIONS, COMMON_OPTIONS, OPTIONS, closest, type OptionName } from './options';
// Registers all bundled renderer adapters (side-effect) — required by
// dev/build/start commands that render pages.
import './renderers';

const { values, positionals } = readArgs();

const command = positionals[0];

/** Reads the command line; a mistake in it gets one line and exit code 2, not a stack trace. */
function readArgs() {
  try {
    return parseArgs({ allowPositionals: true, options: OPTIONS });
  } catch (err) {
    const { code, message } = err as { code?: string; message: string };
    const option = code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' ? /'-{1,2}([\w-]+)/.exec(message)?.[1] : undefined;
    const meant = option && closest(option, Object.keys(OPTIONS));
    console.error(option ? `  ✖ Unknown option --${option}.${meant ? ` Did you mean --${meant}?` : ''}` : `  ✖ ${message.split('. ')[0]}.`);
    console.error('    pledge <command> --help lists the options of a command.');
    process.exit(2);
  }
}

async function main() {
  if (values.version) {
    await printVersion();
    process.exit(0);
  }
  if (values.help || !command) {
    console.log((command && commandHelpText(command)) || helpText());
    process.exit(0);
  }
  const unread = (Object.keys(values) as OptionName[]).filter((o) => COMMAND_OPTIONS[command] && ![...COMMON_OPTIONS, ...COMMAND_OPTIONS[command]].includes(o));
  if (unread.length > 0) console.error(`  ⚠ pledge ${command} does not use ${unread.map((o) => `--${o}`).join(', ')} (pledge ${command} --help).`);

  const opts = {
    port: parsePort(values.port),
    hostname: values.hostname,
  };

  switch (command) {
    case 'dev': {
      const { devCommand } = await import('./commands/dev');
      await devCommand({ ...opts, https: values.https as boolean | undefined });
      break;
    }
    case 'build': {
      const { buildCommand } = await import('./commands/build');
      if (values.release) {
        // Build into a fresh release folder; switch to it only once the build succeeded.
        const { newReleaseOutDir, ensureReleasesDir, activateRelease, pruneReleases } = await import('./commands/release');
        const outDir = newReleaseOutDir();
        ensureReleasesDir(process.cwd());
        process.env.PLEDGE_OUT_DIR = outDir;
        await buildCommand();
        activateRelease(process.cwd(), outDir);
        pruneReleases(process.cwd());
        console.log(`\n  ✓ Release ${outDir} is active. A server started with \`pledge start --reload\` switches to it without downtime.\n`);
        break;
      }
      await buildCommand();
      break;
    }
    case 'egress': {
      const { egressCommand } = await import('./commands/egress');
      const { loadConfig } = await import('./config-loader');
      process.exitCode = await egressCommand(await loadConfig(), { write: values.write as boolean | undefined, json: values.json as boolean | undefined });
      break;
    }
    case 'release': {
      const { releaseCommand } = await import('./commands/release');
      process.exitCode = await releaseCommand(positionals[1]);
      break;
    }
    case 'start': {
      const { startCommand } = await import('./commands/start');
      const workers = values.workers ? Number(values.workers) : undefined;
      if (workers !== undefined && (!Number.isInteger(workers) || workers < 1 || workers > 64)) {
        console.error('  ✖ --workers must be a whole number from 1 to 64');
        process.exit(2);
      }
      const seconds = values.seconds ? Number(values.seconds) : undefined;
      if (seconds !== undefined && (!values.profile || !(seconds > 0 && seconds <= 3600))) {
        console.error('  ✖ --seconds goes with --profile and must be from 1 to 3600');
        process.exit(2);
      }
      await startCommand({ ...opts, profile: values.profile as boolean | undefined, seconds, static: values.static as boolean | undefined, sandbox: values.sandbox as boolean | undefined, verify: values.verify as boolean | undefined, reload: values.reload as boolean | undefined, workers });
      break;
    }
    case 'routes': {
      const { routesCommand } = await import('./commands/routes');
      const { loadConfig } = await import('./config-loader');
      process.exitCode = await routesCommand(await loadConfig(), { json: values.json });
      break;
    }
    case 'seo': {
      const { seoCommand } = await import('./commands/seo');
      process.exitCode = await seoCommand({ url: values.url, remote: values.remote, json: values.json, strict: values.strict });
      break;
    }
    case 'support': {
      const { supportCommand } = await import('./commands/support');
      const { loadConfig } = await import('./config-loader');
      process.exitCode = await supportCommand(await loadConfig(), { output: values.output });
      break;
    }
    case 'doctor': {
      const { doctorCommand } = await import('./commands/doctor');
      const { loadConfig } = await import('./config-loader');
      const config = await loadConfig();
      await doctorCommand(config, { json: values.json, production: values.production as boolean | undefined, fix: values.fix as boolean | undefined });
      break;
    }
    case 'typecheck': {
      const { typecheckCommand } = await import('./commands/typecheck');
      await typecheckCommand({ dir: positionals[1] });
      break;
    }
    case 'typegen': {
      // Typed routes: write .pledge/__pledge_route_types.d.ts without building.
      const { typegenCommand } = await import('./commands/typegen');
      const { loadConfig } = await import('./config-loader');
      const { problems } = await typegenCommand(await loadConfig());
      if (problems.length) process.exit(1);
      break;
    }
    case 'add': {
      // Generators: resource / auth / payments (ROADMAP goals 81–82).
      const { addCommand } = await import('./commands/add');
      const code = addCommand(positionals.slice(1), {
        force: values.force as boolean | undefined,
        dryRun: values['dry-run'] as boolean | undefined,
      });
      if (code !== 0) process.exit(code);
      break;
    }
    case 'clean': {
      const { cleanCommand } = await import('./commands/clean');
      const { loadConfig } = await import('./config-loader');
      const config = await loadConfig();
      await cleanCommand(config, { verbose: values.verbose });
      break;
    }
    case 'init': {
      const { initCommand } = await import('./commands/init');
      await initCommand({
        force: values.force as boolean | undefined,
        skipInstall: values['skip-install'] as boolean | undefined,
      });
      break;
    }
    case 'upgrade': {
      if (values.security) {
        const { securityUpgradeCommand } = await import('./commands/security-upgrade');
        process.exitCode = await securityUpgradeCommand(process.cwd(), { check: values.check as boolean | undefined, skipInstall: values['skip-install'] as boolean | undefined });
        break;
      }
      const { upgradeCommand } = await import('./commands/upgrade');
      await upgradeCommand({
        check: values.check as boolean | undefined,
        skipCodemods: values['skip-codemods'] as boolean | undefined,
        skipInstall: values['skip-install'] as boolean | undefined,
        force: values.force as boolean | undefined,
      });
      break;
    }
    case 'codemod': {
      const { runCodemod, listCodemods } = await import('./commands/codemod');
      const codemodName = positionals[1];
      if (!codemodName) {
        // List available codemods if no name provided
        const codemods = listCodemods();
        console.log('\n  Available codemods:');
        for (const c of codemods) {
          console.log(`    ${c.name} — ${c.description}`);
        }
        console.log('\n  Usage: pledge codemod <name> <path>\n');
        break;
      }
      const targetPath = positionals[2] ?? '.';
      await runCodemod({ name: codemodName, path: targetPath, dryRun: Boolean(values['dry-run'] || values.check) });
      break;
    }
    case 'docker': {
      const { generateDockerfile, generateDockerIgnore, generateDockerCompose, writableFolders } = await import('./commands/docker');
      const subcommand = positionals[1] ?? 'generate';
      const writable = subcommand === 'check' ? [] : writableFolders((await (await import('./config-loader')).loadConfig()).capabilities);
      if (subcommand === 'compose') {
        await generateDockerCompose({ port: opts.port, writable });
        console.log('  ✓ docker-compose.yml generated');
      } else if (subcommand === 'ignore') {
        await generateDockerIgnore(undefined, writable);
        console.log('  ✓ .dockerignore generated');
      } else if (subcommand === 'check') {
        // ROADMAP-2 goal 181: static hardening checks for ./Dockerfile and ./docker-compose.yml.
        const { dockerCheckCommand } = await import('./commands/docker');
        process.exitCode = dockerCheckCommand(process.cwd()) ? 0 : 1;
      } else {
        await generateDockerfile({ port: opts.port, writable, output: values.output as string | undefined });
        console.log('  ✓ Dockerfile generated');
      }
      break;
    }
    case 'deploy': {
      if (positionals[1] === 'init') {
        // ROADMAP-2 goal 188: self-hosting templates (node, docker, procfile, render, fly, helm).
        const { writeDeployTarget, DEPLOY_TARGETS } = await import('./commands/deploy-targets');
        const { readFileSync, existsSync } = await import('node:fs');
        const target = (values.target as string | undefined) ?? positionals[2];
        if (!target) throw new Error(`pledge deploy init --target <${DEPLOY_TARGETS.join('|')}>`);
        const pkgPath = join(process.cwd(), 'package.json');
        const name = existsSync(pkgPath) ? (JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: string }).name : undefined;
        const { writableFolders } = await import('./commands/docker');
        const writable = writableFolders((await (await import('./config-loader')).loadConfig()).capabilities);
        const written = writeDeployTarget(process.cwd(), target, { name, port: opts.port, writable, force: values.force as boolean | undefined });
        for (const f of written) console.log(`  ✓ ${f}`);
        break;
      }
      console.log(deployOptionalNotice());
      const { deploy, detectTarget } = await import('pledgestack-deploy');
      const { loadConfig } = await import('./config-loader');
      const config = await loadConfig();
      const target = values.target as 'cloudflare' | 'vercel' | 'netlify' | 'auto' | undefined;
      // G-67 strict path: when a signed SBOM ships with the build, verify
      // provenance before uploading. No signature = no provenance claim —
      // signing is opt-in (PLEDGE_SBOM_SIGN); a present-but-unverifiable
      // signature under strict mode fails the deploy. deploy() rebuilds, so
      // the check runs as its afterBuild hook: on the output that ships.
      const { strictSbomCheck } = await import('./commands/sbom-verify');
      const { refuseServerParts } = await import('./commands/deploy-static');
      const vercel = (!target || target === 'auto' ? detectTarget(config) : target) === 'vercel';
      const result = await deploy(config, {
        vercelOutputReady: vercel,
        afterBuild: async () => {
          if (config.security === 'strict') await strictSbomCheck(config.rootDir, config.outDir);
          if (vercel) {
            const { buildVercelOutput, describeVercelOutput } = await import('./commands/vercel-output');
            describeVercelOutput(await buildVercelOutput(config, { staticOnly: values.force as boolean | undefined }));
          } else if (!values.force) await refuseServerParts(config);
        },
        target,
        dryRun: values['dry-run'] as boolean | undefined,
        branch: values.branch as string | undefined,
        project: values.project as string | undefined,
        verbose: values.verbose as boolean | undefined,
      });
      if (!result.success) {
        console.error(`\n  ✖ ${result.message}`);
        process.exit(1);
      }
      console.log(`\n  ✓ ${result.message}`);
      if (result.url) console.log(`  → ${result.url}`);
      console.log(`  (${result.durationMs}ms)\n`);
      break;
    }
    case 'verify': {
      const { verifyCommand } = await import('./commands/verify');
      await verifyCommand({ dist: values.dist as string | undefined, keep: values.keep as boolean | undefined });
      break;
    }
    case 'auth': {
      const { authCommand } = await import('./commands/auth');
      await authCommand({ subcommand: positionals[1], revokeAll: values['revoke-all'] as boolean | undefined });
      break;
    }
    case 'sessions':
    case 'maintenance': {
      // Incident tooling (ROADMAP-2 goal 190).
      const { sessionsCommand, maintenanceCommand } = await import('./commands/incident');
      const { loadConfig } = await import('./config-loader');
      const config = await loadConfig();
      if (command === 'sessions') await sessionsCommand(config, positionals[1], { all: values.all as boolean | undefined, user: values.user as string | undefined });
      else maintenanceCommand(config, positionals[1], { message: values.message as string | undefined });
      break;
    }
    case 'audit': {
      if (positionals[1] === 'verify-log') {
        const { verifyLogCommand } = await import('./commands/audit');
        await verifyLogCommand(positionals[2], { json: values.json as boolean | undefined });
        break;
      }
      if (positionals[1] === 'capabilities') {
        const { capabilitiesCommand } = await import('./commands/capability-diff');
        const { loadConfig } = await import('./config-loader');
        const config = await loadConfig();
        process.exitCode = capabilitiesCommand(config.rootDir, {
          check: values.check as boolean | undefined,
          diff: values.diff as string | undefined,
          markdown: values.markdown as boolean | undefined,
          json: values.json as boolean | undefined,
          output: values.output as string | undefined,
          outDir: config.outDir,
        });
        break;
      }
      const { auditCommand } = await import('./commands/audit');
      await auditCommand({
        dir: positionals[1],
        json: values.json as boolean | undefined,
        diff: values.diff as string | undefined,
        markdown: values.markdown as boolean | undefined,
        output: values.output as string | undefined,
      });
      break;
    }
    case 'qualify': {
      if (values['no-js']) {
        const { probeCommand } = await import('./commands/probe');
        const { loadConfig } = await import('./config-loader');
        process.exitCode = await probeCommand(await loadConfig(), { noJs: true, url: values.url as string | undefined, remote: values.remote as boolean | undefined, json: values.json as boolean | undefined, sarif: values.sarif as string | undefined });
        break;
      }
      const { qualifyCommand } = await import('./commands/qualify');
      await qualifyCommand({ run: values.run as boolean | undefined });
      break;
    }
    case 'report': {
      const { reportCommand } = await import('./commands/report');
      const { loadConfig } = await import('./config-loader');
      process.exitCode = await reportCommand(positionals[1], await loadConfig(), {
        json: values.json as boolean | undefined,
        markdown: values.markdown as boolean | undefined,
        check: values.check as boolean | undefined,
        strict: values.strict as boolean | undefined,
        run: values.run as boolean | undefined,
        diff: values.diff as string | undefined,
        against: values.against as string | undefined,
        digest: values.digest as string | undefined,
        target: positionals[2],
        sarif: values.sarif as string | undefined,
        openapi: values.openapi as string | undefined,
        url: values.url as string | undefined,
        key: values.key as string | undefined,
        output: values.output as string | undefined,
      });
      break;
    }
    case 'probe': {
      const { probeCommand } = await import('./commands/probe');
      const { loadConfig } = await import('./config-loader');
      process.exitCode = await probeCommand(await loadConfig(), {
        url: values.url as string | undefined,
        remote: values.remote as boolean | undefined,
        only: values.only as string | undefined,
        json: values.json as boolean | undefined,
        sarif: values.sarif as string | undefined,
      });
      break;
    }
    case 'onion': {
      const { onionCommand } = await import('./commands/onion');
      const { loadConfig } = await import('./config-loader');
      process.exitCode = await onionCommand(positionals[1], await loadConfig(), {
        json: values.json as boolean | undefined,
        output: values.output as string | undefined,
      });
      break;
    }
    case 'privacy': {
      const { privacyCommand } = await import('./commands/privacy-manifest');
      const { loadConfig } = await import('./config-loader');
      await privacyCommand(await loadConfig(), {
        json: values.json as boolean | undefined,
        markdown: values.markdown as boolean | undefined,
        check: values.check as boolean | undefined,
        output: values.output as string | undefined,
      });
      break;
    }
    default:
      console.error(`  ✖ Unknown command: ${command}.${closest(command, COMMAND_NAMES) ? ` Did you mean pledge ${closest(command, COMMAND_NAMES)}?` : ''}`);
      console.error('    pledge --help lists the commands.');
      process.exit(1);
  }
}

async function printVersion() {
  try {
    const { readFile } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    const pkgPath = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'package.json');
    const pkg = JSON.parse(await readFile(pkgPath, 'utf-8')) as { version?: string };
    console.log(pkg.version ?? 'unknown');
  } catch {
    console.log('unknown');
  }
}

main().catch((err) => {
  // Print a one-line message for expected failures (bad flags, missing files);
  // set PLEDGE_DEBUG=1 for the full stack.
  console.error(err instanceof Error && !process.env.PLEDGE_DEBUG ? `Error: ${err.message}` : err);
  process.exit(1);
});
