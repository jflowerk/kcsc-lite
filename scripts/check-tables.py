#!/usr/bin/env python3
"""표 점검: 변환된 표에서 행마다 칸 수가 다른(병합 셀이 밀린) 표를 찾는다.
결과는 화면과 data/table-check.json 에 남기고, GitHub Actions 요약에도 적는다.
칸이 밀린 표가 있어도 실패로 처리하지 않는다(데이터 갱신은 계속 진행)."""
import glob, json, os, re

total = bad = 0
bad_codes = set()
for f in sorted(glob.glob('data/codes/*.json')):
    c = json.load(open(f, encoding='utf-8'))
    for s in c.get('sections', []):
        for body in re.findall(r'\[표\]\n([\s\S]*?)\n\[/표\]', s.get('text') or ''):
            rows = [l for l in body.split('\n') if l.startswith('| ')]
            if len(rows) < 2:
                continue
            total += 1
            if len({l.count(' | ') + 1 for l in rows}) > 1:
                bad += 1
                bad_codes.add(f"{c.get('codeType')} {c.get('code')}")

result = {'tables': total, 'misaligned': bad, 'codes': sorted(bad_codes)}
json.dump(result, open('data/table-check.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
line = f"표 점검: 전체 {total:,}개 중 칸이 밀린 표 {bad:,}개 (기준 {len(bad_codes)}건)"
print(line)
if os.environ.get('GITHUB_STEP_SUMMARY'):
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as fh:
        fh.write(f"\n- {line}\n")
