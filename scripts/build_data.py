"""대시보드 자료(data/*.json) 만들기 — 26-2 캡스톤디자인 학생 결과(이종현·정환) 기준.

학생들이 고른 모형을 그대로 쓴다.
  - 수온: CatBoost F3(입력 23개) · 반복 764 · 깊이 4 · l2 5 · 시드 42
  - 전기전도도(EC): CatBoost F4(입력 38개) · 반복 151 · 깊이 4 · l2 5 · 시드 42
대시보드의 매일 지도는 위 설정으로 「쓸 수 있는 모든 날짜(1~18차 수표면 + 호소측정망)」를 학습한 최종 모형으로 계산한다.
학생들의 조사일 제외 검증(포스터 제작 및 결과/.all_surveys_*)과 같은 절차에서 평가일만 빼지 않은 것이다.
입력 만들기(전일 값, 3·7일 창은 각각 2·5일 이상 있을 때만 평균, 균형 가중)는 학생 결과를 행 단위로 다시 계산해 맞춘 방식이다(점검 출력 참고).

읽는 곳(캡스톤디자인 폴더 기준)
  현장계측 및 측정망 자료/모델에 사용된 정보 정리본/1~9 *.xlsx         상류 수질·유량·기상 일자료, 호소측정망
  현장계측 및 측정망 자료/수표면 시간동기화 현장계측자료/정리본(1-18차, 수온·EC)/*.xlsx   현장 수표면 계측
  미팅자료/결과/{GAM,RF,CatBoost}_팔당호_{수온,EC}/development*_predictions.csv          개발검증(12~14차) 예측
  포스터 제작 및 결과/.all_surveys_{temperature,ec}/…/NN_predictions.csv               조사일 제외 검증(1~18차) 예측
쓰는 곳: 대시보드/data/*.json, 대시보드/models/*.cbm(최종 모형)
  model_temp·model_ec(나무), daily(날짜별 입력·예측 요약), station_daily·station_scores(측정망), dev_scores(개발검증 비교),
  loso_scores(조사일 제외 검증·공간 순위상관), survey_rel(공간 비교: 실측 값 없이 조사일 안 상대 순위 0~100만),
  shap(원인 분석: 날짜별 입력 기여), drivers(추이·상관용 입력 원자료), data_status(자료 상태), importance·features
  data/lake_geometry.json(조사 수역 격자·경계·측정망 위치)은 그대로 쓴다.

실행: python scripts/build_data.py --public          (공개용: 현장 계측 셀 자료 survey_cells.json을 만들지 않고, 있으면 지운다)
      python scripts/build_data.py                   (내 컴퓨터용: 조사일 지도 옆에 수표면 관측·조사일 제외 예측을 같이 본다)
      다른 위치에서: --root "D:/김동현/석사/수업/26-2/캡스톤디자인"
필요 패키지: numpy, pandas, openpyxl, catboost (scripts/requirements.txt)
"""
import argparse
import datetime as dt
import json
import os
import tempfile
from pathlib import Path

import numpy as np
import pandas as pd
from catboost import CatBoostRegressor, Pool

HERE = Path(__file__).resolve().parent
DASH = HERE.parent
DATE_FROM, DATE_TO = '2023-08-01', '2026-03-31'
HOURS = list(range(9, 18))      # 09~17시 매시 예측의 평균(조사 시간대)
DEV_END, VAL_END = '2024-11-01', '2025-04-18'
SURVEY_DATES = ['2023-08-18', '2023-09-22', '2023-10-27', '2023-12-07', '2024-03-13', '2024-04-17', '2024-05-03',
                '2024-06-12', '2024-08-09', '2024-09-04', '2024-11-01', '2025-03-14', '2025-03-28', '2025-04-18',
                '2025-05-13', '2025-06-12', '2025-07-11', '2026-03-12']

BASE6 = ['x', 'y', 'doy_sin', 'doy_cos', 'hour_sin', 'hour_cos']
FLOW = ['q_bukhan_d1', 'q_namhan_d1', 'q_gyeongan_d1', 'q_total_d1', 'q_bukhan_ratio_d1', 'q_namhan_ratio_d1']
MET = [f'{v}_{s}_d1' for s in ('yangpyeong', 'gwangju') for v in ('air', 'rain', 'wind_u', 'wind_v')]


def up(k, sfx='d1'):
    return [f'up_{k}_{r}_{sfx}' for r in ('bukhan', 'namhan', 'gyeongan')]


def window(k):
    return ([f'up_{k}_{r}_mean{w}' for r in ('bukhan', 'namhan', 'gyeongan') for w in (3, 7)]
            + ['q_bukhan_mean3', 'q_namhan_mean3', 'q_gyeongan_mean3', 'air_yangpyeong_mean3', 'air_gwangju_mean3',
               'rain_yangpyeong_sum3', 'rain_yangpyeong_sum7', 'rain_gwangju_sum3', 'rain_gwangju_sum7'])


def feature_set(k, stage):
    f = {'F1': BASE6 + up(k), 'F2': BASE6 + up(k) + FLOW, 'F3': BASE6 + up(k) + FLOW + MET}
    f['F4'] = f['F3'] + window(k)
    return f[stage]


TARGETS = {
    'Temp': dict(key='temp', name='수온', unit='°C', stage='F3', iterations=764, folder='수온', loso='temperature',
                 flag='수온 사용', col='수온 (℃)', lake_col='수온(℃)', min_value=None),
    'EC': dict(key='ec', name='전기전도도(EC)', unit='μS/cm', stage='F4', iterations=151, folder='EC', loso='ec',
               flag='EC 사용', col='전기전도도 (μS/cm)', lake_col='전기전도도(μS/cm)', min_value=80),
}
for _t in TARGETS.values():
    _t['features'] = feature_set(_t['key'], _t['stage'])

LABEL = {
    'x': '위치 x', 'y': '위치 y', 'doy_sin': '연중일 sin', 'doy_cos': '연중일 cos', 'hour_sin': '시각 sin', 'hour_cos': '시각 cos',
    'q_bukhan_d1': '청평댐 전일 방류량', 'q_namhan_d1': '이포보 전일 방류량', 'q_gyeongan_d1': '경안천 전일 유량',
    'q_total_d1': '세 하천 전일 총유량', 'q_bukhan_ratio_d1': '북한강 유량 비율', 'q_namhan_ratio_d1': '남한강 유량 비율',
    'q_bukhan_mean3': '청평댐 방류량 3일 평균', 'q_namhan_mean3': '이포보 방류량 3일 평균', 'q_gyeongan_mean3': '경안천 유량 3일 평균',
}
RIV = {'bukhan': '북한강(가평)', 'namhan': '남한강(양평)', 'gyeongan': '경안천'}
STN = {'yangpyeong': '양평', 'gwangju': '경기광주'}
for r, n in RIV.items():
    for k, kn in (('temp', '수온'), ('ec', 'EC')):
        LABEL[f'up_{k}_{r}_d1'] = f'{n} 전일 {kn}'
        LABEL[f'up_{k}_{r}_mean3'] = f'{n} {kn} 3일 평균'
        LABEL[f'up_{k}_{r}_mean7'] = f'{n} {kn} 7일 평균'
for s, n in STN.items():
    LABEL.update({f'air_{s}_d1': f'{n} 전일 기온', f'rain_{s}_d1': f'{n} 전일 강수량', f'wind_u_{s}_d1': f'{n} 전일 바람 동서',
                  f'wind_v_{s}_d1': f'{n} 전일 바람 남북', f'air_{s}_mean3': f'{n} 기온 3일 평균',
                  f'rain_{s}_sum3': f'{n} 강수량 3일 합', f'rain_{s}_sum7': f'{n} 강수량 7일 합'})


def group_of(f):
    if f in ('x', 'y'):
        return '위치'
    if f.startswith('doy'):
        return '계절'
    if f.startswith('hour'):
        return '시각'
    if 'mean' in f or 'sum' in f:
        return '3·7일 창'
    if f.startswith('up_'):
        return '상류 수질(전일)'
    if f.startswith('q_'):
        return '유량(전일)'
    return '기상(전일)'


# ---------------------------------------------------------------- 입력 자료
def one(folder, prefix):
    m = [p for p in folder.iterdir() if p.name.startswith(prefix) and p.suffix == '.xlsx']
    if len(m) != 1:
        raise FileNotFoundError(f'{folder}에서 「{prefix}」로 시작하는 엑셀 파일을 하나 찾지 못했다: {m}')
    return m[0]


def raw_daily(info):
    """날짜별 당일 값(상류 수질 일평균, 방류량·유량, 기상 일자료)."""
    cols = {}
    def daily(prefix):
        d = pd.read_excel(one(info, prefix), sheet_name='일자료')
        d['일자'] = pd.to_datetime(d['일자'])
        return d.set_index('일자')
    for key, pre in (('bukhan', '1. '), ('namhan', '2. '), ('gyeongan', '3. ')):
        d = daily(pre)
        cols[f'up_temp_{key}'] = d['수온 일평균(℃)']
        cols[f'up_ec_{key}'] = d['전기전도도 일평균(μS/cm)']
    for key, pre in (('bukhan', '5. '), ('namhan', '6. '), ('gyeongan', '7. ')):
        cols[f'q_{key}'] = daily(pre).iloc[:, 0]
    for key, pre in (('yangpyeong', '8. '), ('gwangju', '9. ')):
        d = daily(pre)
        cols[f'air_{key}'] = d['기온 일평균(℃)']
        cols[f'rain_{key}'] = d['강수량 일합(mm)']
        cols[f'wind_u_{key}'] = d['바람 U 일평균(m/s, +동향)']
        cols[f'wind_v_{key}'] = d['바람 V 일평균(m/s, +북향)']
    raw = pd.DataFrame(cols)
    raw = raw.reindex(pd.date_range(raw.index.min(), raw.index.max(), freq='D')).astype(float)
    raw['q_total'] = raw.q_bukhan + raw.q_namhan + raw.q_gyeongan
    raw['q_bukhan_ratio'] = raw.q_bukhan / raw.q_total
    raw['q_namhan_ratio'] = raw.q_namhan / raw.q_total
    return raw


def daily_inputs(raw):
    """그날 모형에 들어갈 값: d1 = 전일, 3·7일 창 = 전일까지 3·7일(3일 창은 2일 이상, 7일 창은 5일 이상 있을 때)."""
    lag = raw.shift(1)
    out = pd.DataFrame(index=raw.index)
    for c in raw.columns:
        out[f'{c}_d1'] = lag[c]
    def roll(c, w, how):
        r = lag[c].rolling(w, min_periods=-(-2 * w // 3))
        return r.mean() if how == 'mean' else r.sum()
    for k in ('temp', 'ec'):
        for r in RIV:
            for w in (3, 7):
                out[f'up_{k}_{r}_mean{w}'] = roll(f'up_{k}_{r}', w, 'mean')
    for r in RIV:
        out[f'q_{r}_mean3'] = roll(f'q_{r}', 3, 'mean')
    for s in STN:
        out[f'air_{s}_mean3'] = roll(f'air_{s}', 3, 'mean')
        for w in (3, 7):
            out[f'rain_{s}_sum{w}'] = roll(f'rain_{s}', w, 'sum')
    out.index.name = 'date'
    return out.reset_index()


def calendar(df):
    ts = pd.to_datetime(df.timestamp)
    df['date'] = ts.dt.normalize()
    n = np.where(ts.dt.is_leap_year, 366, 365)
    ph = 2 * np.pi * (ts.dt.dayofyear - 1) / n
    hr = 2 * np.pi * (ts - df['date']).dt.total_seconds() / 86400
    df['doy_sin'], df['doy_cos'], df['hour_sin'], df['hour_cos'] = np.sin(ph), np.cos(ph), np.sin(hr), np.cos(hr)
    return df


def surface_rows(folder, t):
    parts = []
    for n in range(1, 19):
        d = pd.read_excel(one(folder, f'{n}차 ('), sheet_name='자료')
        d = d.loc[d[t['flag']].fillna('').astype(str).str.strip().str.upper().eq('O')]
        d = d.rename(columns={'UTM_E (m)': 'x', 'UTM_N (m)': 'y', t['col']: 'target'})
        d['timestamp'] = pd.to_datetime(d['일시'], errors='coerce')
        for c in ('x', 'y', 'target'):
            d[c] = pd.to_numeric(d[c], errors='coerce')
        ok = d.timestamp.notna() & np.isfinite(d[['x', 'y', 'target']]).all(axis=1)
        if t['min_value'] is not None:
            ok &= d.target.ge(t['min_value'])
        d = d.loc[ok].copy()
        d['unit'] = np.floor(d.x / 100).astype(int).astype(str) + '_' + np.floor(d.y / 100).astype(int).astype(str)
        d['source'], d['survey'] = 'surface', n
        parts.append(d[['timestamp', 'x', 'y', 'source', 'survey', 'unit', 'target']])
    return pd.concat(parts, ignore_index=True)


def lake_rows(info, t):
    d = pd.read_excel(one(info, '4. '), sheet_name='자료')
    d = d.rename(columns={'UTM 52N X(m)': 'x', 'UTM 52N Y(m)': 'y', t['lake_col']: 'target', '측정소명': 'unit'})
    d['timestamp'] = pd.to_datetime(d['일자'].astype(str) + ' ' + d['채수시각'].astype(str), errors='coerce')
    for c in ('x', 'y', 'target'):
        d[c] = pd.to_numeric(d[c], errors='coerce')
    ok = d.timestamp.notna() & np.isfinite(d[['x', 'y', 'target']]).all(axis=1)
    if t['min_value'] is not None:
        ok &= d.target.ge(t['min_value'])
    d = d.loc[ok]
    d = d.loc[d.timestamp.dt.normalize().between(pd.Timestamp(DATE_FROM), pd.Timestamp(DATE_TO))].copy()
    d['source'], d['survey'] = 'lake', 0
    return d[['timestamp', 'x', 'y', 'source', 'survey', 'unit', 'target']].reset_index(drop=True)


def balanced_weights(rows):
    """자료원 → 날짜 → 100 m 셀(측정소) → 관측행 순서로 같은 비중. 합 = 1."""
    r = rows[['source', 'unit']].copy()
    r['date'] = pd.to_datetime(rows.timestamp).dt.normalize()
    n_date = r.groupby('source').date.transform('nunique')
    n_unit = r.groupby(['source', 'date']).unit.transform('nunique')
    n_row = r.groupby(['source', 'date', 'unit']).unit.transform('size')
    return (1.0 / (r.source.nunique() * n_date * n_unit * n_row)).to_numpy()


def scores(rows, pred):
    w = balanced_weights(rows)
    w = w / w.sum()
    y = rows.target.to_numpy(float)
    e = np.asarray(pred, float) - y
    sst = np.sum(w * (y - np.sum(w * y)) ** 2)
    return {'rmse': float(np.sqrt(np.sum(w * e ** 2))), 'mae': float(np.sum(w * np.abs(e))), 'bias': float(np.sum(w * e)),
            'r2': float(1 - np.sum(w * e ** 2) / sst) if sst > 0 else None}


def pct_rank(s):
    """조사일 안 상대 순위: 0 = 가장 낮은 셀, 100 = 가장 높은 셀(같은 값은 평균 순위)."""
    n = len(s)
    return ((s.rank(method='average') - 1) / max(n - 1, 1) * 100).round().astype(int)


def r(v, k=3):
    return None if v is None or (isinstance(v, float) and not np.isfinite(v)) else round(float(v), k)


# ---------------------------------------------------------------- 실행
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=os.environ.get('CAPSTONE_ROOT', str(DASH.parent)), help='캡스톤디자인 폴더')
    ap.add_argument('--out', default=str(DASH / 'data'), help='JSON을 쓸 폴더')
    ap.add_argument('--public', action='store_true', help='공개용: 현장 계측 셀 자료(survey_cells.json)를 빼고 만든다')
    ap.add_argument('--threads', type=int, default=4)
    a = ap.parse_args()
    root, out = Path(a.root), Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (DASH / 'models').mkdir(exist_ok=True)
    info = root / '현장계측 및 측정망 자료' / '모델에 사용된 정보 정리본'
    surf_dir = root / '현장계측 및 측정망 자료' / '수표면 시간동기화 현장계측자료' / '정리본(1-18차, 수온·EC)'
    res = root / '미팅자료' / '결과'
    poster = root / '포스터 제작 및 결과'

    def dump(name, obj, n=None):
        p = out / f'{name}.json'
        p.write_text(json.dumps(obj, ensure_ascii=False, separators=(',', ':'), allow_nan=False), encoding='utf-8')
        print(f'{name:16s} {p.stat().st_size / 1024:7.0f} KB' + (f'  {n}' if n else ''))

    raw = raw_daily(info)
    DI = daily_inputs(raw)
    days = DI[(DI.date >= DATE_FROM) & (DI.date <= DATE_TO)].reset_index(drop=True)
    dstr = days.date.dt.strftime('%Y-%m-%d').tolist()
    s2n = {d: i + 1 for i, d in enumerate(SURVEY_DATES)}

    geo = json.loads((out / 'lake_geometry.json').read_text(encoding='utf-8'))
    G = pd.DataFrame([g for g in geo if g['kind'] == 'grid'])
    ST = pd.DataFrame([g for g in geo if g['kind'] == 'station']).set_index('id')
    nd, ng = len(days), len(G)
    doy = days.date.dt.dayofyear.to_numpy()
    L = np.where(days.date.dt.is_leap_year, 366, 365)
    ds, dc = np.sin(2 * np.pi * (doy - 1) / L), np.cos(2 * np.pi * (doy - 1) / L)

    day_cols = sorted({f for t in TARGETS.values() for f in t['features'] if f not in BASE6})
    daily = {'date': dstr, 'survey': [s2n.get(d) for d in dstr]}
    for c in day_cols:
        daily[c] = [r(v, 6) for v in days[c]]
    station = {'site': [], 'date': []}
    model_info, dev_rows, loso_rows, imp_rows, st_err = [], [], [], [], []
    lake_days = set()
    cells_all = {}
    rel_cells = {}
    shap_out = {}

    for T, t in TARGETS.items():
        cols = t['features']
        print(f'\n==== {t["name"]} · CatBoost {t["stage"]} ({len(cols)}개 입력, 반복 {t["iterations"]})')
        S = surface_rows(surf_dir, t)
        Lk = lake_rows(info, t)
        rows = calendar(pd.concat([S, Lk], ignore_index=True)).merge(DI, on='date', how='left')
        w = balanced_weights(rows) * len(rows)
        params = dict(iterations=t['iterations'], depth=4, l2_leaf_reg=5, loss_function='RMSE', random_seed=42,
                      allow_writing_files=False, verbose=False)

        # 점검: 학생들의 조사일 제외 검증 18차를 같은 절차로 다시 계산해 예측이 같은지 본다
        lp = poster / f'.all_surveys_{t["loso"]}' / f'.all_surveys_{t["loso"]}'
        ev = pd.Timestamp(SURVEY_DATES[-1])
        tr = rows.date.ne(ev)
        chk = CatBoostRegressor(**params, thread_count=a.threads).fit(Pool(rows.loc[tr, cols], rows.target[tr], weight=balanced_weights(rows[tr]) * tr.sum()))
        te = rows[(rows.date == ev) & (rows.source == 'surface')]
        ref = pd.read_csv(lp / '18_predictions.csv')
        diff = np.abs(chk.predict(te[cols]) - ref.prediction.to_numpy()).max() if len(ref) == len(te) else np.inf
        print(f'  점검: 학생 조사일 제외 검증(18차) 예측과 최대 차이 {diff:.1e}')
        if diff > 1e-6:
            raise SystemExit('학생 결과와 입력 재구성이 다르다. 원자료 파일이 바뀌었는지 확인하세요.')

        # 최종 모형: 쓸 수 있는 모든 날짜
        m = CatBoostRegressor(**params, thread_count=a.threads).fit(Pool(rows[cols], rows.target, weight=w))
        cbm = DASH / 'models' / f'최종모형_{t["folder"]}_CatBoost_{t["stage"]}.cbm'
        m.save_model(str(cbm))
        with tempfile.TemporaryDirectory() as td:
            jp = Path(td) / 'm.json'
            m.save_model(str(jp), format='json')
            j = json.loads(jp.read_text())
        ff = j['features_info']['float_features']
        fidx = {f['flat_feature_index']: f['feature_index'] for f in ff}
        trees = [[[fidx.get(s['float_feature_index'], s['float_feature_index']) for s in tr_['splits']],
                  [s['border'] for s in tr_['splits']], [round(v, 9) for v in tr_['leaf_values']]] for tr_ in j['oblivious_trees']]
        scale, bias = j['scale_and_bias'][0], j['scale_and_bias'][1][0]
        dump(f'model_{t["key"]}', {'target': T, 'features': cols, 'scale': scale, 'bias': bias, 'trees': trees}, f'나무 {len(trees)}그루')

        # 점검: 브라우저와 같은 계산(나무 직접 계산, 결측 = 가장 낮은 값)이 CatBoost 예측과 같은지
        rng = np.random.default_rng(1)
        Xc = rows[cols].to_numpy(np.float64)[rng.choice(len(rows), 3000, replace=False)]
        Xg = np.column_stack([np.repeat(G.x, 1), np.repeat(G.y, 1)])
        Xd = days[cols[6:]].to_numpy(np.float64)[rng.choice(nd, len(Xg))]
        Xc = np.vstack([Xc, np.column_stack([Xg, np.tile([ds[0], dc[0], 0.5, -0.8], (len(Xg), 1)), Xd])])
        Xe = np.where(np.isnan(Xc.astype(np.float32).astype(np.float64)), -np.inf, Xc.astype(np.float32).astype(np.float64))
        acc = np.zeros(len(Xe))
        for f_, b_, v_ in trees:
            idx = np.zeros(len(Xe), int)
            for i, (f, bd) in enumerate(zip(f_, b_)):
                idx |= (Xe[:, f] > bd).astype(int) << i
            acc += np.asarray(v_)[idx]
        d2 = np.abs(bias + scale * acc - m.predict(Xc)).max()
        print(f'  점검: 나무 직접 계산과 CatBoost 예측의 최대 차이 {d2:.1e} (결측 포함 {int(np.isnan(Xc).any(axis=1).sum())}행)')
        if d2 > 1e-4:
            raise SystemExit('나무 직접 계산이 CatBoost 예측과 다르다.')

        model_info.append({'target': T, 'name': t['name'], 'unit': t['unit'], 'feature_set': t['stage'], 'inputs': len(cols),
                           'trees': len(trees), 'depth': 4, 'l2': 5, 'learning_rate': r(m.learning_rate_, 4), 'seed': 42,
                           'train_rows': int(len(rows)), 'surface_rows': int((rows.source == 'surface').sum()),
                           'lake_rows': int((rows.source == 'lake').sum()), 'lake_dates': int(rows[rows.source == 'lake'].date.nunique()),
                           'surveys': 18, 'train_from': str(rows.date.min().date()), 'train_to': str(rows.date.max().date()),
                           'hour_from': HOURS[0], 'hour_to': HOURS[-1], 'built_at': dt.date.today().isoformat(),
                           'field_cells': not a.public})

        # 날짜별 격자 예측 요약(09~17시 평균)
        P = np.zeros((nd, ng))
        Ps = np.zeros((len(ST), nd))
        Dv = days[cols[6:]].to_numpy(np.float32)
        for h in HOURS:
            hs, hc = np.sin(2 * np.pi * h / 24), np.cos(2 * np.pi * h / 24)
            X = np.column_stack([np.tile(G.x, nd), np.tile(G.y, nd), np.repeat(ds, ng), np.repeat(dc, ng),
                                 np.full(nd * ng, hs), np.full(nd * ng, hc), np.repeat(Dv, ng, axis=0)]).astype(np.float32)
            P += m.predict(X).reshape(nd, ng) / len(HOURS)
            Xs = np.vstack([np.column_stack([np.full(nd, s.x), np.full(nd, s.y), ds, dc, np.full(nd, hs), np.full(nd, hc), Dv])
                            for _, s in ST.iterrows()]).astype(np.float32)
            Ps += m.predict(Xs).reshape(len(ST), nd) / len(HOURS)
        k = t['key']
        dec = 2 if T == 'Temp' else 1
        daily[f'{k}_mean'] = [round(float(v), dec) for v in P.mean(axis=1)]
        daily[f'{k}_min'] = [round(float(v), dec) for v in P.min(axis=1)]
        daily[f'{k}_max'] = [round(float(v), dec) for v in P.max(axis=1)]
        daily[f'{k}_missing'] = [int(v) for v in days[cols[6:]].isna().sum(axis=1)]

        # 측정망 지점: 날짜별 예측(09~17시 평균), 관측(수층 평균), 관측 시각 예측
        lk = rows[rows.source == 'lake'].copy()
        lk['pred'] = m.predict(lk[cols])
        lg = lk.groupby(['unit', 'date']).agg(obs=('target', 'mean'), po=('pred', 'mean'), n=('target', 'size'))
        lake_days |= set(lk.date.dt.strftime('%Y-%m-%d'))
        if not station['site']:
            for s in ST.index:
                station['site'] += [s] * nd
                station['date'] += dstr
        pr, ob, po, nl = [], [], [], []
        for si, s in enumerate(ST.index):
            for i, d in enumerate(days.date):
                o = lg.loc[(s, d)] if (s, d) in lg.index else None
                pr.append(round(float(Ps[si, i]), dec))
                ob.append(None if o is None else round(float(o.obs), dec))
                po.append(None if o is None else round(float(o.po), dec))
                nl.append(None if o is None else int(o.n))
        station.update({f'{k}_pred': pr, f'{k}_obs': ob, f'{k}_pred_at_obs': po, f'{k}_layers': nl})

        # 측정망 지점 오차: 개발검증 기간(12~14차 기간, 학습에 안 쓴 모형) — 학생 개발검증 예측 파일
        dv = pd.read_csv(res / f'CatBoost_팔당호_{t["folder"]}' / f'development_{t["stage"]}_predictions.csv')
        dv = dv[dv.source == 'lake'].copy()
        dv['date'] = pd.to_datetime(dv.timestamp).dt.normalize()
        dg = dv.groupby(['unit', 'date']).agg(obs=('target', 'mean'), pred=('prediction', 'mean')).reset_index()
        fg = lg.reset_index()
        for s in ST.index:
            a1 = dg[dg.unit == s]
            e1 = a1.pred - a1.obs
            a2 = fg[fg.unit == s]
            e2 = a2.po - a2.obs
            st_err.append({'target': T, 'site': s, 'dev_days': int(len(a1)), 'dev_rmse': r(np.sqrt(np.mean(e1 ** 2)) if len(a1) else None),
                           'dev_bias': r(e1.mean() if len(a1) else None), 'fit_days': int(len(a2)),
                           'fit_rmse': r(np.sqrt(np.mean(e2 ** 2))), 'fit_bias': r(e2.mean())})

        # 개발검증 비교표(12~14차, 동일 관측행) — 학생 결과 파일에서 계산
        def load(path, col='prediction'):
            p = pd.read_csv(path)
            p = calendar(p).merge(DI, on='date', how='left')
            p['pred'] = p[col]
            p['k'] = p.timestamp.astype(str) + '|' + p.x.round(3).astype(str) + '|' + p.y.round(3).astype(str) + '|' + p.source
            return p
        cdir, gdir, rdir = (res / f'{mdl}_팔당호_{t["folder"]}' for mdl in ('CatBoost', 'GAM', 'RF'))
        base = load(cdir / 'development_F1_predictions.csv')
        f4 = feature_set(t['key'], 'F4')
        common = set(base.loc[base[f4].notna().all(axis=1), 'k'])
        specs = [('GAM', 'F0', gdir / 'development_predictions.csv', 'GAM' if T == 'Temp' else 'prediction')]
        specs += [('RF', f'F{i}', rdir / f'development_F{i}_predictions.csv', 'prediction') for i in range(1, 5)]
        specs += [('CatBoost', f'F{i}', cdir / f'development_F{i}_predictions.csv', 'prediction') for i in range(1, 5)]
        for mdl, fs, path, col in specs:
            p = load(path, col)
            c = p[p.k.isin(common)]
            sc = scores(c, c.pred)
            by = {'lake': scores(c[c.source == 'lake'], c.pred[c.source == 'lake'])['rmse'],
                  'surface': scores(c[c.source == 'surface'], c.pred[c.source == 'surface'])['rmse']}
            for sv, g in c[c.source == 'surface'].groupby('survey'):
                by[f's{sv}'] = scores(g, g.pred)['rmse']
            dev_rows.append({'target': T, 'model': mdl, 'features': fs, 'inputs': 6 if fs == 'F0' else len(feature_set(t['key'], fs)),
                             'selected': mdl == 'CatBoost' and fs == t['stage'], 'rows': int(len(c)),
                             **{kk: r(v, 4) for kk, v in sc.items()}, **{f'rmse_{kk}': r(v, 4) for kk, v in by.items()}})
        print(f'  개발검증 비교(동일 관측행 {dev_rows[-1]["rows"]:,}행): ' + ', '.join(f"{x['model']} {x['features']} {x['rmse']:.3f}" for x in dev_rows if x['target'] == T))

        # 조사일 제외 검증(LOSO, 1~18차) — 학생 포스터 결과 예측 파일
        # 공간 비교용으로는 실측 값 대신 「그 조사일 안 상대 순위(0~100)」만 내보낸다.
        for n in range(1, 19):
            p = pd.read_csv(lp / f'{n:02d}_predictions.csv')
            sc = scores(p, p.prediction)
            d = SURVEY_DATES[n - 1]
            g = p.groupby('unit').agg(x=('x', 'mean'), y=('y', 'mean'), obs=('target', 'mean'), pred=('prediction', 'mean'), n=('target', 'size'))
            ro, rp = pct_rank(g.obs), pct_rank(g.pred)
            q_o, q_p = g.obs >= g.obs.quantile(0.75), g.pred >= g.pred.quantile(0.75)
            q_lo, q_pl = g.obs <= g.obs.quantile(0.25), g.pred <= g.pred.quantile(0.25)
            row = {'target': T, 'survey': n, 'date': d, 'rows': int(len(p)), 'cells': int(len(g)),
                   **{kk: r(v, 3) for kk, v in sc.items()},
                   'spearman': r(g.obs.corr(g.pred, method='spearman'), 3),
                   'top25': r((q_o & q_p).sum() / q_o.sum(), 3), 'low25': r((q_lo & q_pl).sum() / q_lo.sum(), 3)}
            if not a.public:
                row['obs_mean'] = r(p.target.mean(), 2)
            loso_rows.append(row)
            for u, q in g.iterrows():
                rc = rel_cells.setdefault((n, u), {'s': n, 'x': round(q.x, 1), 'y': round(q.y, 1)})
                rc[f'{k}_o'], rc[f'{k}_p'] = int(ro[u]), int(rp[u])
                if not a.public:
                    cc = cells_all.setdefault((n, u), {'survey': n, 'date': d, 'cell': u, 'x': round(q.x, 1), 'y': round(q.y, 1)})
                    cc[f'{k}_obs'], cc[f'{k}_loso'], cc[f'{k}_n'] = round(q.obs, dec), round(q.pred, dec), int(q.n)
        lr_ = [x for x in loso_rows if x['target'] == T]
        print(f'  조사일 제외 검증 18회 RMSE 평균 {np.mean([x["rmse"] for x in lr_]):.3f} {t["unit"]} · 공간 순위상관 평균 {np.mean([x["spearman"] for x in lr_]):.2f}')

        # 입력별 중요도(최종 모형)
        imp = m.get_feature_importance(type='PredictionValuesChange')
        for f, v in zip(cols, imp):
            imp_rows.append({'target': T, 'feature': f, 'label': LABEL.get(f, f), 'group': group_of(f), 'share': r(v, 2)})

        # 원인 분석: 날짜별 SHAP(격자 표본 × 09~17시 평균) — 기준값 + 입력별 기여 = 그날 표본 평균 예측
        samp = G.iloc[::6]
        ns = len(samp)
        vals = np.zeros((nd, len(cols)))
        base = None
        for h in HOURS:
            hs, hc = np.sin(2 * np.pi * h / 24), np.cos(2 * np.pi * h / 24)
            X = np.column_stack([np.tile(samp.x, nd), np.tile(samp.y, nd), np.repeat(ds, ns), np.repeat(dc, ns),
                                 np.full(nd * ns, hs), np.full(nd * ns, hc), np.repeat(Dv, ns, axis=0)]).astype(np.float32)
            sv = m.get_feature_importance(Pool(X), type='ShapValues', thread_count=a.threads)
            base = float(sv[0, -1])
            vals += sv[:, :-1].reshape(nd, ns, len(cols)).mean(axis=1) / len(HOURS)
        shap_out[T] = {'base': round(base, 4), 'features': cols, 'cells': ns,
                       'values': [[round(float(v), 4 if T == 'Temp' else 3) for v in row_] for row_ in vals]}
        print(f'  원인 분석(SHAP): 격자 {ns}칸 표본 × {len(HOURS)}시간 × {nd}일')

    daily['lake_obs'] = [1 if d in lake_days else 0 for d in dstr]
    dump('daily', daily, f'{nd}일 · 입력 {len(day_cols)}개')
    dump('station_daily', station, f'{len(station["site"])}행')
    dump('station_scores', st_err)
    dump('model_info', model_info)
    dump('dev_scores', dev_rows)
    dump('loso_scores', loso_rows)
    dump('importance', imp_rows)
    dump('shap', shap_out)
    dump('survey_rel', list(rel_cells.values()), f'{len(rel_cells)}셀 · 실측 값 없이 조사일 안 상대 순위만')

    # 추이·상관용 입력 원자료(당일 값, 창 계산을 위해 7일 앞부터)
    rw = raw.loc[pd.Timestamp(DATE_FROM) - pd.Timedelta(days=7):pd.Timestamp(DATE_TO)]
    dcols = [c for c in ['up_temp_bukhan', 'up_temp_namhan', 'up_temp_gyeongan', 'up_ec_bukhan', 'up_ec_namhan', 'up_ec_gyeongan',
                         'q_bukhan', 'q_namhan', 'q_gyeongan', 'q_total', 'q_bukhan_ratio', 'q_namhan_ratio',
                         'air_yangpyeong', 'air_gwangju', 'rain_yangpyeong', 'rain_gwangju'] if c in rw.columns]
    drivers = {'date': [d.strftime('%Y-%m-%d') for d in rw.index]}
    for c in dcols:
        drivers[c] = [r(v, 4) for v in rw[c]]
    dump('drivers', drivers, f'{len(rw)}일 · {len(dcols)}개')

    # 자료 상태
    per = raw.loc[DATE_FROM:DATE_TO]
    SRC = [('up_temp_bukhan', '한강 수질자동측정망 · 가평(북한강)', '수온 일평균', '℃'), ('up_ec_bukhan', '한강 수질자동측정망 · 가평(북한강)', 'EC 일평균', 'μS/cm'),
           ('up_temp_namhan', '한강 수질자동측정망 · 양평(남한강)', '수온 일평균', '℃'), ('up_ec_namhan', '한강 수질자동측정망 · 양평(남한강)', 'EC 일평균', 'μS/cm'),
           ('up_temp_gyeongan', '한강 수질자동측정망 · 경안천', '수온 일평균', '℃'), ('up_ec_gyeongan', '한강 수질자동측정망 · 경안천', 'EC 일평균', 'μS/cm'),
           ('q_bukhan', '청평댐', '방류량 일평균', 'm³/s'), ('q_namhan', '이포보', '방류량 일평균', 'm³/s'), ('q_gyeongan', '경안천 · 광주시(경안교)', '유량 일평균', 'm³/s'),
           ('air_yangpyeong', '기상청 양평 ASOS', '기온·강수·바람', ''), ('air_gwangju', '기상청 경기광주 AWS', '기온·강수·바람', '')]
    status = {'period': [DATE_FROM, DATE_TO], 'sources': [], 'lake': [], 'surveys': [], 'gaps': {}}
    for c, name, item, unit in SRC:
        v = raw[c].dropna()
        miss = per[c].isna()
        runs = (miss != miss.shift()).cumsum()[miss]
        longest = int(runs.value_counts().max()) if miss.any() else 0
        status['sources'].append({'key': c, 'name': name, 'item': item, 'first': str(v.index.min().date()), 'last': str(v.index.max().date()),
                                  'missing': int(miss.sum()), 'days': int(len(per)), 'longest_gap': longest})
    lk_all = lake_rows(info, TARGETS['Temp'])
    lk_all['date'] = lk_all.timestamp.dt.normalize()
    for s_, g_ in lk_all.groupby('unit'):
        status['lake'].append({'site': s_, 'dates': int(g_.date.nunique()), 'rows': int(len(g_)), 'first': str(g_.date.min().date()), 'last': str(g_.date.max().date())})
    for T, t in TARGETS.items():
        miss = days[t['features'][6:]].isna().any(axis=1)
        runs = []
        cur = None
        for d_, mm in zip(dstr, miss):
            if mm and cur is None:
                cur = [d_, d_]
            elif mm:
                cur[1] = d_
            elif cur is not None:
                runs.append(cur); cur = None
        if cur is not None:
            runs.append(cur)
        status['gaps'][T] = {'days': int(miss.sum()), 'runs': runs}
    for n in range(1, 19):
        sv_ = {'survey': n, 'date': SURVEY_DATES[n - 1]}
        for T, t in TARGETS.items():
            rr = [x for x in loso_rows if x['target'] == T and x['survey'] == n][0]
            sv_[f'{t["key"]}_rows'], sv_[f'{t["key"]}_cells'] = rr['rows'], rr['cells']
        status['surveys'].append(sv_)
    status['built_at'] = dt.date.today().isoformat()
    dump('data_status', status)
    labels = {f: {'label': LABEL.get(f, f), 'group': group_of(f)} for f in day_cols + BASE6}
    dump('features', labels)
    sc_path = out / 'survey_cells.json'
    if a.public:
        sc_path.unlink(missing_ok=True)
        print('survey_cells     공개용이라 만들지 않음(현장 계측 자료)')
    else:
        dump('survey_cells', list(cells_all.values()), f'{len(cells_all)}셀')
    for old in ('model_trees', 'scores', 'test_diff', 'survey_scores', 'model_comparison'):
        (out / f'{old}.json').unlink(missing_ok=True)


if __name__ == '__main__':
    main()
