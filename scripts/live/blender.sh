# 점검용: . blender.sh 로 읽어서 써요. QA_ROOT(임시 폴더)를 먼저 정하세요.
BL="/c/Program Files/Blender Foundation/Blender 5.3/blender.exe"
# bstart <이름> [blender 인자...] : 임시 설정 폴더의 Blender 를 띄우고 PID(Windows)를 <이름>.pid 에 적어요
bstart() {
  local n=$1; shift
  mkdir -p "$QA_ROOT/ctl-$n"; rm -f "$QA_ROOT/ctl-$n"/*
  BLENDER_USER_RESOURCES="$(cygpath -w "$QA_ROOT/bres")" QA_CTL="$(cygpath -w "$QA_ROOT/ctl-$n")" \
    "$BL" -p 0 0 1100 700 "$@" --python "$(cygpath -w /c/Users/ysm71/Desktop/ClaudeApp/scripts/live/blender-ctl.py)" > "$QA_ROOT/$n.log" 2>&1 &
  local sp=$!
  sleep 1; cat /proc/$sp/winpid > "$QA_ROOT/$n.pid"
}
# brun <이름> '<python>' : 그 Blender 에서 실행하고 out 을 돌려받아요
brun() {
  local d="$QA_ROOT/ctl-$1"
  rm -f "$d/out.txt"; printf '%s\n' "$2" > "$d/in.tmp"; mv "$d/in.tmp" "$d/in.py"
  for i in $(seq 1 100); do [ -f "$d/out.txt" ] && { cat "$d/out.txt"; echo; return 0; }; sleep 0.3; done
  echo "NO ANSWER from $1"; return 1
}
