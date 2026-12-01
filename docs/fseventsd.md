# When the Mac file change service uses too much memory

Each Mac that runs work reads the macOS file change service, `fseventsd`, about once a minute without administrator access.
The optional daemon reading does not hold up ordinary CPU or memory sampling.
The reading uses the footprint that `top` reports, already including compressed memory, and processor use as a percentage of one core.
The memory warning identifies this footprint separately from task resident memory and swap.
A footprint over 1 GB raises one first-mate notice per process identity and a card naming the Mac and its reading.
A healthy copy typically uses a few megabytes; brief growth can subside, so a large reading is not a reason to restart on a timer.

## Restart on that Mac

Choose Restart file change service on the affected Mac to open the macOS administrator prompt.
Infinitary does not read or store the administrator password.
From another computer, open Restart from Terminal on the card and run its one line on the affected Mac.
Both paths check the daemon’s identity and footprint, save a ten-second diagnostic, then recheck identity and ensure the footprint still exceeds 1 GB before signaling it.
An identity mismatch, a healthy reading, or a failed sample does not signal the daemon.
The sample stays on that Mac in a private administrator-owned directory under `/private/var/tmp`. macOS starts a fresh copy; the card measures the new footprint before reporting the difference.
The in-app restart uses the footprint measured immediately before signaling.
The card reports an unconfirmed restart if the replacement cannot be measured within the confirmation window.
Reopening Infinitary does not replay a pending restart.
Do not assume this difference is the change in free RAM or swap.

Restarting does not change your file contents, but applications watching files can miss changes, lose a watch or rescan files.
Infinitary reopens its own long-running Claude Code attachments on their next turn once it observes a new copy, without interrupting the current turn.
It does not reopen other applications’ watches.
Infinitary does not restart the service automatically.
