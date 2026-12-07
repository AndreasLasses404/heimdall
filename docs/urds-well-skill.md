---
name: urds-well
description: Use when the owner and Claude agree on work to do later, or the owner says "add to the list", "add a to-do", "put it in Urd's Well", "note it for later" or similar, in any repo. Adds a card to Urd's Well, Heimdall's task board, with the `heimdall well add` command. Never edit docs/TODO.md for this.
---

# Add a card to Urd's Well

Urd's Well is the owner's to-do list: the task board in Heimdall. Its cards are stored in Heimdall's database. The `heimdall` command writes to that database whether or not Heimdall is running.

## When

- You and the owner agree that something should be done later rather than now.
- The owner asks you to add something to the list, the to-do list, the backlog or Urd's Well.

Don't add a card for work you're about to do in this session.

## How

1. Write a short imperative title (at most 200 characters), such as "Paginate the queue endpoint".
2. Put the agreed details in the notes: what and why, the decisions already made, and pointers to files or links. A later Mímir run uses the title and notes as its prompt, so make them stand on their own.
3. Run, from the repo the work is for:

   ```bash
   heimdall well add --title "<title>" --notes "<notes>"
   ```

   - The repo comes from the checkout's `origin`. Add `--repo owner/name` only when the work is for a different repo than the current checkout.
   - For long or multi-line notes, write them to a temporary file and use `--notes-file <path>` instead of `--notes`.
4. Tell the owner the card id the command printed (`Added <id>: <title> (<repo>)`).

## When it fails

- **Exit 2 naming the repos your GitHub token can reach:** the repo isn't one Heimdall manages. Tell the owner and ask which repo to use, or whether to add it to the GitHub token's repository access. Never pick another repo yourself.
- **Exit 2 naming a field (title, notes):** fix the input and run it again.
- **`heimdall: command not found`:** tell the owner to run `npm link` in the Heimdall repo once.

Never edit `docs/TODO.md` for to-do items: it only points to Urd's Well now.
