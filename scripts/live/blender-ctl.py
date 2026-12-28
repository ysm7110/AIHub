# 점검용: 시험용 Blender 를 밖에서 조종해요. 반드시 임시 설정 폴더(BLENDER_USER_RESOURCES)로 띄운 Blender 에서만.
# blender.exe [파일.blend] --python blender-ctl.py   (환경 변수 QA_CTL=명령 폴더)
# <폴더>/in.py 가 생기면 Blender 주 흐름에서 실행하고, out 값을 <폴더>/out.txt 에 적어요. 연결 번호는 적지 마세요.
import os
import sys
import traceback

import bpy

if not os.environ.get('BLENDER_USER_RESOURCES'):
    sys.exit('BLENDER_USER_RESOURCES is not set')
D = os.environ['QA_CTL']
os.makedirs(D, exist_ok=True)


def poll():
    src = os.path.join(D, 'in.py')
    if os.path.exists(src):
        with open(src, encoding='utf-8') as f:
            code = f.read()
        os.remove(src)
        g = {'bpy': bpy, 'out': 'ok'}
        try:
            exec(code, g)
        except Exception:
            g['out'] = traceback.format_exc()
        with open(os.path.join(D, 'out.tmp'), 'w', encoding='utf-8') as f:
            f.write(str(g['out']))
        os.replace(os.path.join(D, 'out.tmp'), os.path.join(D, 'out.txt'))
    return 0.3


bpy.app.timers.register(poll, persistent=True)
