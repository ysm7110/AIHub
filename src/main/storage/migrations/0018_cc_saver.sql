-- [cc] 토큰 절약 (Claude Code rooms). 0 = off (default; every existing room and every new room unless the user turns
-- it on in the room settings).
-- concise: 간결 답변 - config/token-saver.default.json conciseHint is added to the system prompt.
-- trim_output: 긴 명령 결과 줄이기 - Bash commands matching trimPatterns keep their whole output in a log file and
-- Claude reads only the error / warning lines, the last lines and the log path (src/main/claudeCode/trimOutput.ts).
ALTER TABLE cc_rooms ADD COLUMN concise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cc_rooms ADD COLUMN trim_output INTEGER NOT NULL DEFAULT 0;
