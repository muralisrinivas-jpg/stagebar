# StageBar

By Rolxx.

A band above the prompt in Claude Code. Each part of a video is one track cut into its stages (storyboard, animation, sound, review, delivered); the stage in work fills as its jobs run. Under the tracks, every running job with its per cent and the time it has left. When a job ends, a toast in the app and, on a Mac, a notification with a sound.

Jobs and stages show only when they are reported with the helper, which the mod copies to `~/.claude/stagebar/stagebar.py`:

    python3 ~/.claude/stagebar/stagebar.py run --name "Render part 2" --part "Part 2" -- <command>
    python3 ~/.claude/stagebar/stagebar.py start "Cut out pictures" --total 4
    python3 ~/.claude/stagebar/stagebar.py set "Cut out pictures" 2 4
    python3 ~/.claude/stagebar/stagebar.py finish "Cut out pictures"
    python3 ~/.claude/stagebar/stagebar.py stage "Part 2" animation --video "My video"

Claude is told how to do this by the mod itself, so nobody types these by hand. `/stagebar hide` and `/stagebar show` switch the band off and on in a chat; `/stagebar` lists what it holds.

The time left comes from the job's own progress, or, before it has reported any, from how long a job of the same name took before.

## Install

From a shell, with the path of this folder on your computer:

    claude plugin marketplace add "<path to this folder>"
    claude plugin install stagebar@rolxx-tools

It then loads in every new chat. It needs Python 3.8 or later for the helper. The Mac notification and sound are Mac only; elsewhere the alert is the notice in the app.

If PulseWise is also on, chats are told to report to both bars. To use StageBar alone, switch PulseWise off: `claude plugin disable pulsewise@zoke` (it is not removed, and `claude plugin enable pulsewise@zoke` brings it back).
