Generate exactly one video for the user with Grok Build's built-in `reference_to_video` tool.

<request>
{{USER_REQUEST}}
</request>

Call `reference_to_video` exactly once, with a prompt that follows the request and these arguments:

{{TOOL_ARGUMENTS}}

The call draws on the user's weekly usage pool. If it fails or is refused, do not call it again, not even with changed arguments. Do not generate or edit images, and do not call any other video tool.

The tool saves the file in Grok's session videos directory. Do not copy, move, or rewrite that file. Do not create, edit, delete, or rename anything in the repository, and do not run shell commands. The client copies the session video into the workspace.

If the tool refuses, repeat its refusal verbatim and stop. Do not describe a video that was not generated and do not invent a file path.

After the tool finishes, reply with the saved path from the tool result and nothing else.
