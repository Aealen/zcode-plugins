import { createHash } from "node:crypto";
import { git } from "./exec.mjs";

const SEP = "\u0001";
const FORMAT = [
  "%(refname)",
  "%(objectname)",
  "%(objecttype)",
  "%(*objectname)",
  "%(HEAD)",
  "%(upstream:short)",
  "%(upstream:track)",
  "%(committerdate:unix)",
].join(SEP);

// `%(upstream:track)` 的取值形如 "[ahead 4]"、"[behind 2]"、"[ahead 1, behind 3]"、"[gone]"。
function parseTrack(track) {
  const ahead = /ahead (\d+)/.exec(track);
  const behind = /behind (\d+)/.exec(track);
  return {
    ahead: ahead ? Number(ahead[1]) : 0,
    behind: behind ? Number(behind[1]) : 0,
    gone: track.includes("[gone]"),
  };
}

/**
 * 列出全部分支与标签，并算出每条提交上的引用装饰。
 *
 * 附注标签指向的是标签对象，`%(*objectname)` 给出它最终指向的提交，
 * 所以装饰挂在提交上，与轻量标签一致。
 *
 * 返回：
 * - `branches`：本地分支在前（含上游与领先/落后数），远程跟踪分支在后
 * - `tags`：`id` 为剥离后的提交
 * - `decorations`：提交 id → 标签列表，顺序为 HEAD、本地、远程、tag: xxx
 * - `stamp`：引用状态指纹，引用有增删移动时必然变化，用于判断缓存是否失效
 */
export async function listRefs(cwd, { headId = "" } = {}) {
  const out = await git(cwd, [
    "for-each-ref",
    "--sort=refname",
    `--format=${FORMAT}`,
    "refs/heads",
    "refs/remotes",
    "refs/tags",
  ]);
  const local = [];
  const remote = [];
  const tags = [];
  const decorations = Object.create(null);
  const fingerprint = headId ? [`HEAD=${headId}`] : [];
  const decorate = (id, label) => {
    if (id) (decorations[id] ??= []).push(label);
  };
  if (headId) decorate(headId, "HEAD");

  for (const line of out.split("\n")) {
    if (!line) continue;
    const [refname, objectname, , peeled, isHead, upstream, track, committerDate] = line.split(SEP);
    const timeMs = Number(committerDate) * 1000;
    fingerprint.push(`${refname}=${objectname}`);
    if (refname.startsWith("refs/heads/")) {
      const name = refname.slice("refs/heads/".length);
      const { ahead, behind, gone } = parseTrack(track);
      local.push({
        name,
        remote: null,
        current: isHead === "*",
        upstream: upstream || null,
        ahead,
        behind,
        gone,
        tip: objectname,
        timeMs,
      });
      decorate(objectname, name);
    } else if (refname.startsWith("refs/remotes/")) {
      const name = refname.slice("refs/remotes/".length);
      const remoteName = name.slice(0, name.indexOf("/"));
      // origin/HEAD 只是指向默认分支的指针，不单独算一支，否则默认分支上会多一个标签。
      if (name.slice(remoteName.length + 1) === "HEAD") continue;
      remote.push({
        name,
        remote: remoteName,
        current: false,
        upstream: null,
        ahead: 0,
        behind: 0,
        gone: false,
        tip: objectname,
        timeMs,
      });
      decorate(objectname, name);
    } else if (refname.startsWith("refs/tags/")) {
      const name = refname.slice("refs/tags/".length);
      const id = peeled || objectname;
      tags.push({ name, id });
      decorate(id, `tag: ${name}`);
    }
  }
  return {
    branches: [...local, ...remote],
    tags,
    decorations,
    stamp: createHash("sha1").update(fingerprint.join("\n")).digest("hex"),
  };
}
