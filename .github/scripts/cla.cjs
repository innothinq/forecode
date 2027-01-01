// The CLA check. It runs with write access on `pull_request_target`, so it reads the pull request
// through the API only and never checks out or runs its code.
const SENTENCE = "I have read the CLA Document and I hereby sign the CLA";
const ALLOWED = ["rgevrek", "dependabot[bot]"];
const FILE = { path: "signatures/cla.json", ref: "cla-signatures" };
const CONTEXT = "CLA";

module.exports = async ({ github, context, core }) => {
  const repo = context.repo;
  const number = context.issue.number;
  const document = `https://github.com/${repo.owner}/${repo.repo}/blob/main/CLA.md`;

  const read = async () => {
    let data;
    try {
      ({ data } = await github.rest.repos.getContent({ ...repo, ...FILE }));
    } catch (error) {
      if (error.status === 404) return { signed: [] }; // nobody has signed yet
      throw error;
    }
    return { sha: data.sha, signed: JSON.parse(Buffer.from(data.content, "base64").toString()).signedContributors };
  };

  const { data: pull } = await github.rest.pulls.get({ ...repo, pull_number: number });
  if (pull.state !== "open") return;
  const commits = await github.paginate(github.rest.pulls.listCommits, { ...repo, pull_number: number, per_page: 100 });
  // Who opened it counts too; a commit whose address belongs to no GitHub account has no author.
  const people = new Map([[pull.user.id, pull.user.login]]);
  const unknown = new Set();
  for (const c of commits) {
    if (c.author?.id) people.set(c.author.id, c.author.login);
    else unknown.add(c.sha.slice(0, 7));
  }

  let { sha, signed } = await read();
  const comment = context.payload.comment;
  if (comment?.body.trim() === SENTENCE && people.has(comment.user.id) && !signed.some((s) => s.id === comment.user.id)) {
    signed = [...signed, { name: comment.user.login, id: comment.user.id, comment_id: comment.id, created_at: comment.created_at, repoId: context.payload.repository.id, pullRequestNo: number }];
    await github.rest.repos.createOrUpdateFileContents({
      ...repo,
      path: FILE.path,
      branch: FILE.ref,
      ...(sha ? { sha } : {}),
      message: `${comment.user.login} signed the CLA in #${number}`,
      content: Buffer.from(JSON.stringify({ signedContributors: signed }, null, 2) + "\n").toString("base64"),
    });
  }

  const missing = [...people].filter(([id, login]) => !ALLOWED.includes(login) && !signed.some((s) => s.id === id)).map(([, login]) => login);
  const ok = !missing.length && !unknown.size;
  await github.rest.repos.createCommitStatus({
    ...repo,
    sha: pull.head.sha,
    context: CONTEXT,
    state: ok ? "success" : "failure",
    target_url: document,
    description: ok ? "Everyone has signed the CLA" : missing.length ? "Someone has not signed the CLA yet" : "A commit belongs to no GitHub account",
  });
  core.info(ok ? "signed" : `missing: ${[...missing, ...unknown].join(", ")}`);
  if (ok) return;

  const marker = "<!-- forecode-cla -->";
  const comments = await github.paginate(github.rest.issues.listComments, { ...repo, issue_number: number, per_page: 100 });
  const body = [
    marker,
    `Thank you for the contribution. Before it can be merged, please read the [CLA](${document})${missing.length ? ` and sign it, ${missing.map((m) => `@${m}`).join(", ")},` : ""} by commenting:`,
    "",
    `> ${SENTENCE}`,
    ...(unknown.size ? ["", `These commits belong to no GitHub account: ${[...unknown].join(", ")}. Add their email address to yours, then comment \`recheck\`.`] : []),
  ].join("\n");
  const ours = comments.find((c) => c.user.type === "Bot" && c.body.startsWith(marker));
  if (!ours) await github.rest.issues.createComment({ ...repo, issue_number: number, body });
  else if (ours.body !== body) await github.rest.issues.updateComment({ ...repo, comment_id: ours.id, body });
};
