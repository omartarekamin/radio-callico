Use the duplication-eliminator agent to review the following specific files for duplicated logic and redundancy:

$ARGUMENTS

**Instructions for the agent:**
- Analyze ONLY the files listed above — do not scan the broader codebase
- If a listed file does not exist, say so and skip it
- If no files were provided (arguments are empty), stop and tell the user: "Please specify files to analyze. Usage: /dedup <file1> [file2] ..."
- Follow the full duplication-eliminator methodology: discover duplications, classify by severity, present a summary, offer drill-down, then offer implementation
