# Listings: what is in this repository and what the owner submits

Nothing here is submitted, tagged or published. Each section says what the repository already holds, what was
checked, and the steps that need an account.

Do this before any submission: merge the pull request that added these files, so the files below are on `main`.

## Claude Code plugin marketplace

Held in the repository: `.claude-plugin/marketplace.json` (marketplace `tesna`, one plugin `tesna` with source
`./`), `.claude-plugin/plugin.json`, `skills/tesna/SKILL.md` and `hooks/hooks.json`.

A marketplace needs no submission. Once the file is on `main`, anyone can run:

```sh
claude plugin marketplace add tesna-dev/cli
claude plugin install tesna@tesna
```

Checked: `claude plugin validate . --strict` passes, and with an empty `CLAUDE_CONFIG_DIR` the two commands above
add the marketplace and install the plugin from this checkout. `claude plugin details tesna` lists one skill and
one Stop hook.

Rules that matter (from the Claude Code marketplace reference): `name`, `owner` and `plugins` are required; the entry
`name` must equal the `name` in `plugin.json`; a source path starts with `./`; the marketplace `name` must not be a
reserved or look-alike name. Users only receive a new skill when `version` in `.claude-plugin/plugin.json` changes,
so raise it together with the CLI version at each release.

Optional, Anthropic's directory (the catalog on claude.ai and in Cowork):

1. You need a paid claude.ai plan on the account that submits. On Team or Enterprise an Owner submits.
2. Add a square PNG or JPEG icon, 512 to 2048 px on each side and under 2 MB, at `.claude-plugin/icon.png`, or set
   `icon` in `plugin.json`. `claude plugin validate` warns that it is missing. The logo is not in this repository.
3. Run `claude plugin validate . --strict`, then open https://claude.ai/directory/manage and follow "Submit a
   plugin" at https://claude.com/docs/plugins/submit. The portal runs a safety scan and policy review that the
   local command does not, so a clean local run does not guarantee acceptance.

## skills.sh

Held in the repository: `skills/tesna/SKILL.md` with `name` and `description` in its front matter. The repository
also has a maintainer skill, `.claude/skills/verify-prove-verdicts`. It is marked `metadata.internal: true`, which
hides it from `npx skills add`, so an install offers only `tesna`. Without that mark the command lists both skills
and installs both when it runs without a terminal.

There is nothing to submit. The skills CLI reads a GitHub repository directly, and skills.sh ranks skills from the
anonymous install counts the CLI reports (set `DISABLE_TELEMETRY=1` to turn that off for your own tests).

Checked: from a temp folder, `npx skills add <path to this checkout> --list` found one skill, `tesna`, and
`--skill tesna -a claude-code -y` copied it to `.claude/skills/tesna` and wrote `skills-lock.json`. It printed
`Installed 1 skill`. Installing from `tesna-dev/cli` on GitHub could not be checked until this is on `main`.

Steps for the owner:

1. After the merge, in an empty folder run `npx skills add tesna-dev/cli` and confirm it finds one skill.
2. Real installs make the skill appear on skills.sh. Other skills sit at `skills.sh/<owner>/<repo>/<skill>`, so expect
   `https://skills.sh/tesna-dev/cli/tesna`. The install badge follows the same pattern, `https://skills.sh/b/tesna-dev/cli`.
   Neither was checked.

Anyone who installs it should commit `.claude/skills/tesna` and `skills-lock.json`, because `tesna prove` refuses to
run while the working tree has untracked files.

## MCP Registry

Held in the repository: `server.json` at the root. It describes the hosted endpoint
`https://app.tesna.dev/api/v1/mcp` as a `streamable-http` remote under the name `dev.tesna/tesna`, version `0.8.1` (the package version; raise them together).
The endpoint needs an agent token sent as `Authorization: Bearer <token>` (Settings > Agents in Tesna), so the file
declares that header as required and secret. Without a token the endpoint answers 401.

Checked: the file is valid against the registry's published schema
(`https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json`, checked with `ajv-cli`), and the
description is 78 characters (the limit is 100). `mcp-publisher validate` was not run.

The registry checks that the publisher controls the namespace in `name`. It does not check that the publisher controls
the URL. The registry is in preview, so details may change.

Steps for the owner, with the name as written (domain `tesna.dev`):

1. Install the publisher: `brew install mcp-publisher`.
2. Make a key pair. macOS's own `openssl` cannot make Ed25519 keys, so run `brew install openssl@3` and use
   `/opt/homebrew/opt/openssl@3/bin/openssl`:

   ```sh
   openssl genpkey -algorithm Ed25519 -out key.pem
   PUBLIC_KEY="$(openssl pkey -in key.pem -pubout -outform DER | tail -c 32 | base64)"
   echo "v=MCPv1; k=ed25519; p=${PUBLIC_KEY}" > mcp-registry-auth
   ```

   Keep `key.pem` private and out of the repository.
3. Host `mcp-registry-auth` at `https://tesna.dev/.well-known/mcp-registry-auth` (the landing site's repository). It
   must answer 200 with the text, with no redirect. DNS works too: a TXT record at the apex of `tesna.dev`, value
   `v=MCPv1; k=ed25519; p=<PUBLIC_KEY>`, not under a selector like `_mcp-auth`.
4. Log in: `PRIVATE_KEY="$(openssl pkey -in key.pem -noout -text | grep -A3 "priv:" | tail -n +2 | tr -d ' :\n')"`
   then `mcp-publisher login http --domain tesna.dev --private-key "$PRIVATE_KEY"` (use `login dns` for a TXT record).
5. In a checkout of this repository: `mcp-publisher validate`, then `mcp-publisher publish`.
6. Check: `curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=dev.tesna/tesna"`.

Instead of a domain you can publish as `io.github.tesna-dev/tesna` (change `name` in `server.json`). That needs
a GitHub organization owner, and the device login cannot grant an organization namespace today, so log in with a
personal access token that has `read:org`: `mcp-publisher login github --token <token>`.

A published version cannot be edited. To change the file later, raise `version` and publish again.

## GitHub Marketplace (the action)

Held in the repository: `action.yml` at the root with `name: Tesna prove`, `author`, and
`branding: { icon: check-circle, color: green }`. `check-circle` is on GitHub's list of allowed Feather icons and
`green` is an allowed colour. The `description` was shortened to 95 characters: a public report says the publish
form rejects 125 or more, although GitHub's docs state no limit.

Rules from GitHub's docs: the repository is public; it has one `action.yml` at the root; the `name` must be unique, so
it cannot match an existing Marketplace action or category, or a GitHub user or organization other than the
publisher. The name was not searched, so the release form will say if `Tesna prove` is taken. If it is, rename it
in `action.yml`. A listing is not reviewed by GitHub when these hold.

Steps for the owner (a person with owner rights on the `tesna-dev` organization, with two-factor authentication on):

1. Accept the GitHub Marketplace Developer Agreement. The publish checkbox stays disabled until it is accepted, and the
   "Release Action" page offers it.
2. Open `action.yml` on GitHub and use the banner "Draft a release".
3. Tick "Publish this Action to the GitHub Marketplace" and fix anything listed until it says "Everything looks good!".
4. Pick a primary category (a second is optional), enter the version tag the next release will use, add a title, and
   publish the release. Publishing asks for two-factor authentication.
5. Move the `v0` tag to the new release, as for earlier releases, so `uses: tesna-dev/cli@v0` keeps working.

To take it down later, edit each Marketplace release and clear the same checkbox.
