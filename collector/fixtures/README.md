# Fixtures

Screens in the format of `hc read` from a Claude Code agent, with invented text. Visual format (glyphs, numbering, indentation, box lines) is untouched.

- `screen_question.txt` - blocked on a single-choice question (3 options). Answered with `hc keys <t> 2`.
- `screen_permission_unrecorded.txt`, `screen_plan.txt`, `screen_multiselect.txt`, `screen_ten_options.txt`, `screen_running.txt` - INVENTED (not captured from a live agent), written by hand in the visual format of `screen_question.txt`. They exist to prove the parser fails closed; do not treat them as evidence of Claude Code's real layout.
- `screen_permission_hook.txt` - blocked on a permission prompt raised by a hook (Yes / No).
- `screen_tabbed.txt` - blocked on a two-question prompt shown as tabs (Colour, Size, Submit).
