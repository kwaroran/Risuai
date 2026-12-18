#!/usr/bin/env node
// Writes draft notes for the next release to stdout. The release notes
// workflow (.github/workflows/release-notes.yml) runs it on demand, so the
// notes can be copied into a release when it is created.
//
// GitHub's "Generate release notes" only lists merged pull requests, so
// commits pushed straight to main never show up there. This script walks
// every commit since the previous release tag instead:
//
//   1. Merge commits are skipped. They only join history; the commits they
//      bring in are listed on their own.
//   2. Each remaining commit is looked up on GitHub to find the merged pull
//      request that brought it in. All commits of one pull request collapse
//      into a single line that uses the pull request's title.
//   3. Commits that belong to no pull request were pushed directly and get a
//      line of their own, using the commit subject.
//
// Each line is sorted by its changelog:* label when a pull request has one
// (skip-changelog leaves it out), and otherwise by its conventional commit
// prefix: feat -> Added, fix -> Fixed, any other prefix -> Changed, no prefix
// -> Other Changes.
//
// Usage: node .github/scripts/release-notes.mjs [--from <tag>] [--to <ref>]
// Needs GITHUB_REPOSITORY (owner/name) and, for a higher rate limit,
// GITHUB_TOKEN. --from defaults to the newest v* tag reachable from the
// parent of --to, so a run on a commit that is already tagged for the new
// release still lists that release's changes.

import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export const SECTIONS = ['Added', 'Changed', 'Fixed', 'Removed', 'Other Changes']

const LABEL_SECTIONS = {
    'changelog:added': 'Added',
    'changelog:changed': 'Changed',
    'changelog:fixed': 'Fixed',
    'changelog:removed': 'Removed',
}
const SKIP_LABEL = 'skip-changelog'

const TYPE_SECTIONS = {
    feat: 'Added',
    fix: 'Fixed',
    remove: 'Removed',
}

const PREFIX = /^([a-z]+)(\([^)]*\))?!?:\s*\S/i

/** Section for a pull request title or commit subject, from its prefix. */
export function sectionForTitle(title) {
    const match = PREFIX.exec(title.trim())
    if (!match) return 'Other Changes'
    return TYPE_SECTIONS[match[1].toLowerCase()] ?? 'Changed'
}

/** Section for a pull request, or null when it is left out of the notes. */
export function sectionForPull(pull) {
    const labels = (pull.labels ?? []).map((label) => label.name ?? label)
    if (labels.includes(SKIP_LABEL)) return null
    for (const label of labels) {
        if (LABEL_SECTIONS[label]) return LABEL_SECTIONS[label]
    }
    return sectionForTitle(pull.title)
}

/** The merged pull request that brought a commit into the default branch. */
export function pickPull(pulls) {
    const merged = pulls.filter((pull) => pull.merged_at)
    return (
        merged.find((pull) => pull.base?.ref === pull.base?.repo?.default_branch) ??
        merged[0] ??
        null
    )
}

function stripPullNumber(title, number) {
    return title.replace(new RegExp(`\\s*\\(#${number}\\)\\s*$`), '')
}

/**
 * Turns commits (oldest first, merges already removed) and their pull
 * requests into markdown.
 * @param {{sha: string, subject: string, pull: object|null}[]} commits
 */
export function renderNotes(commits) {
    const lines = Object.fromEntries(SECTIONS.map((section) => [section, []]))
    const seenPulls = new Set()

    for (const commit of commits) {
        if (commit.pull) {
            const { number } = commit.pull
            if (seenPulls.has(number)) continue
            seenPulls.add(number)
            const section = sectionForPull(commit.pull)
            if (!section) continue
            lines[section].push(`- ${stripPullNumber(commit.pull.title, number)} (#${number})`)
        } else {
            const section = sectionForTitle(commit.subject)
            lines[section].push(`- ${commit.subject} (${commit.sha.slice(0, 7)})`)
        }
    }

    const parts = SECTIONS.filter((section) => lines[section].length > 0).map(
        (section) => `## ${section}\n\n${lines[section].join('\n')}`,
    )
    if (parts.length === 0) parts.push('No changes since the previous release.')
    return `${parts.join('\n\n')}\n`
}

function git(...args) {
    return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

function listCommits(from, to) {
    const out = git('log', '--no-merges', '--reverse', '--format=%H%x1f%s', `${from}..${to}`)
    if (!out) return []
    return out.split('\n').map((line) => {
        const [sha, subject] = line.split('\x1f')
        return { sha, subject }
    })
}

async function fetchPulls(repo, sha, token) {
    const headers = {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
    }
    if (token) headers.Authorization = `Bearer ${token}`
    const response = await fetch(`https://api.github.com/repos/${repo}/commits/${sha}/pulls`, { headers })
    if (!response.ok) {
        throw new Error(`GitHub answered ${response.status} for commit ${sha}`)
    }
    return response.json()
}

async function mapLimited(items, limit, fn) {
    const results = new Array(items.length)
    let next = 0
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const index = next++
            results[index] = await fn(items[index])
        }
    })
    await Promise.all(workers)
    return results
}

function parseArgs(argv) {
    const args = {}
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--from') args.from = argv[++i]
        else if (argv[i] === '--to') args.to = argv[++i]
        else throw new Error(`Unknown argument: ${argv[i]}`)
    }
    return args
}

async function main() {
    const args = parseArgs(process.argv.slice(2))
    const repo = process.env.GITHUB_REPOSITORY
    if (!repo) throw new Error('GITHUB_REPOSITORY is not set')
    const to = args.to ?? 'HEAD'
    const from = args.from ?? git('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', `${to}^`)

    const commits = listCommits(from, to)
    const withPulls = await mapLimited(commits, 8, async (commit) => ({
        ...commit,
        pull: pickPull(await fetchPulls(repo, commit.sha, process.env.GITHUB_TOKEN)),
    }))
    process.stdout.write(renderNotes(withPulls))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((error) => {
        console.error(error.message)
        process.exit(1)
    })
}
