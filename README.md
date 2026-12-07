# 팔당호 수질의 시공간 추정·예측 대시보드 (공개용)

26-2 캡스톤디자인 학생 결과(이종현·정환, 지도교수 김영도)를 보여주는 정적 웹페이지입니다. 학생들이 고른 모형으로 팔당호 조사 수역의 **수온**과 **전기전도도(EC)**를 매일 100 m 격자에 추정합니다. 서버 없이 GitHub Pages로 배포합니다.

- 수온: CatBoost **F3**(입력 23개: 위치·계절·시각 + 상류 전일 수온 + 유량 + 기상) · 반복 764 · 깊이 4 · l2 5 · 시드 42
- EC: CatBoost **F4**(입력 38개: F3 + 3·7일 창) · 반복 151 · 깊이 4 · l2 5 · 시드 42
- 12~14차 개발검증(같은 관측행) 균형 RMSE: 수온 1.433 °C(GAM 1.548), EC 58.76 μS/cm(GAM 69.15) — 포스터 값과 같습니다.

공개용이라 **현장 수표면 계측 원자료는 들어 있지 않습니다.** 모형과 점수는 현장 계측(1~18차)으로 만든 결과이고, 그래프의 관측값은 팔당호 수질측정망 값입니다.

## 화면 구성

탭 구성은 내린천2 SS 대시보드를, 디자인은 SOFTBOWL SBUx 데모 대시보드를 본떴습니다(Pretendard 글꼴, 브라우저 탭 모양의 탭, 큰 파란 숫자의 KPI 띠, 카드형 현황·순위 막대·지점 상자를 얹은 지도·표·Wing 차트). 맨 위에 탭 줄과 **수온 / 전기전도도(EC)** 고르기, 그 아래 **기준일** 고르기와 KPI 띠(수온·EC 호 평균, 세 하천 총유량, 모형 입력, 선정 모형 점수)가 모든 탭에 함께 있습니다. 선택한 탭·날짜·지점·항목은 주소 끝(`#tab=spatial&date=2025-07-11&site=팔당댐4&target=EC`)에 남아 그대로 링크로 공유할 수 있습니다. 처음 열면 입력이 모두 있는 가장 최근 날짜를 보여줍니다.

- **상세 소개**: 포스터 구성(서론 → 자료 → 모델링 F0~F4 → 결과·결론), 계절별 예측 지도
- **종합**: 구역별 현황 카드 4장과 지점별 순위 막대(측정망 5곳 + 상류 3곳), 측정망 지점 상자를 얹은 호 전체 지도, 지점별 현황 표(전일 대비 ▲▼), 정보원별 기여 비중 Wing 차트(수온 ↔ EC), 운영 요약 자동 문장, 수온·EC 지도 두 장, 최근 90일 전망, 자료 상태 요약
- **예측 지도**: 큰 지도와 하루씩 넘기는 재생
- **추이**: 60일·90일·180일·1년·전체, 작년 같은 기간 겹쳐 보기. 호 평균 예측과 측정망 관측, 상류 세 하천, 방류량·유량, 기온·강수량, 측정망 지점 시계열
- **원인**: 그날 호 평균 예측을 SHAP으로 정보원별 폭포 그래프·입력별 상위 10개로 분해, 최근 1년 정보원별 기여, 조건이 비슷했던 현장 조사일(그날의 조사일 제외 검증 점수)
- **공간 비교**: 조사일마다 실측과 예측의 공간 분포. **실측 값은 싣지 않고 그 조사일 안 100 m 셀끼리의 상대 순위(0~100)만** 보이며, 조사일 제외 예측·최종 모형도 같은 방식으로 순위를 매겨 나란히 비교. 조사일별 공간 순위상관(스피어만 ρ), 상위·하위 25% 구역 일치율
- **상관**: 측정망 관측과 입력 변수(상류 수질·유량·기온·강수)의 상관을 전일·3일·7일로, 칸을 누르면 산점도
- **모델 성능**: 개발검증 비교(포스터 그림), 상세 비교표, 조사일별 정확도, 모형 설명, 지표 설명, 입력별 중요도
- **자료 상태**: 입력 자료별 기간·결측일·가장 긴 결측, 입력 결측 구간, 측정망·현장 계측 자료 수, 관리자 참고 점검사항
- **유역**: 유역도, 유입 하천과 자료 지점, 조사 수역과 측정망, 자료 지점 표, 용어 설명
- **자주 묻는 질문**: 처음 쓰기 · 값 읽기 · 모델·성능 · 한계 18개

## 폴더 구조

```
대시보드/
├── index.html              화면
├── assets/
│   ├── app.js              자료 읽기, 모형 계산, 지도·그래프
│   └── style.css           밝은/어두운 화면 색과 배치
├── data/                   대시보드 자료(scripts/build_data.py, basin.json은 scripts/build_basin.py가 만듦)
│   ├── model_temp.json     수온 CatBoost F3의 대칭 나무 764그루
│   ├── model_ec.json       EC CatBoost F4의 대칭 나무 151그루
│   ├── model_info.json     두 모형의 학습 정보
│   ├── daily.json          날짜별 모형 입력 35개와 예측 요약(974일)
│   ├── station_daily.json  측정망 지점별 예측과 관측(수온·EC)
│   ├── station_scores.json 측정망 지점별 오차(개발검증 기간, 전체 적합)
│   ├── dev_scores.json     개발검증 비교표(GAM F0, 랜덤포레스트·CatBoost F1~F4)
│   ├── loso_scores.json    조사일 제외 검증 1~18차 점수와 공간 순위상관
│   ├── survey_rel.json     공간 비교: 조사일별 100 m 셀의 실측·예측 상대 순위(0~100, 실측 값 없음)
│   ├── shap.json           원인 분석: 날짜별 입력별 SHAP 기여(격자 162칸 표본 × 09~17시 평균)
│   ├── drivers.json        추이·상관용 입력 원자료(상류 수질·유량·기온·강수 당일 값)
│   ├── data_status.json    자료 상태 표
│   ├── importance.json · features.json
│   ├── lake_geometry.json  조사 수역 격자·경계·측정망 위치(UTM 52N)
│   └── basin.json          유역·자료 화면의 지도
├── models/                 최종 모형 파일(.cbm, 수온·EC) — 대시보드는 쓰지 않고 보관용
├── scripts/
│   ├── build_data.py       학생 결과와 원자료에서 data/를 다시 만드는 스크립트
│   ├── build_basin.py      지도 자료 basin.json을 만드는 스크립트
│   ├── geo/                OpenStreetMap 하천·수면(부호화한 텍스트)
│   └── requirements.txt
├── .gitignore              data/survey_cells.json(현장 계측 셀 자료)이 올라가지 않게 막음
└── .nojekyll
```

## 내 컴퓨터에서 보기

`index.html`을 더블클릭해서 열면 브라우저 보안 때문에 `data/*.json`을 읽지 못합니다. 이 폴더에서 간단한 서버를 띄워 여세요.

```bash
cd 대시보드
python -m http.server 8000
```

브라우저에서 <http://localhost:8000> 을 엽니다.

## 자료 다시 만들기

원자료나 학생 결과가 바뀌었을 때만 필요합니다(2~3분, 최종 모형을 다시 학습함). 이 폴더가 `캡스톤디자인/대시보드`에 있으면 경로를 따로 줄 필요가 없습니다.

```bash
pip install -r scripts/requirements.txt
python scripts/build_data.py --public
```

- 읽는 곳(캡스톤디자인 폴더 기준)
  - `현장계측 및 측정망 자료/모델에 사용된 정보 정리본/1~9 *.xlsx` — 상류 수질·유량·기상 일자료, 호소측정망
  - `현장계측 및 측정망 자료/수표면 시간동기화 현장계측자료/정리본(1-18차, 수온·EC)/*.xlsx` — 현장 수표면 계측
  - `미팅자료/결과/{GAM,RF,CatBoost}_팔당호_{수온,EC}/development*_predictions.csv` — 개발검증 예측
  - `포스터 제작 및 결과/.all_surveys_{temperature,ec}/…/NN_predictions.csv` — 조사일 제외 검증 예측
- **최종 모형**: 학생들의 조사일 제외 검증과 같은 절차(입력·균형 가중·설정)에서 평가일을 빼지 않고 1~18차 수표면 + 측정망 전체로 학습합니다. 실행할 때 18차 조사일 제외 예측을 다시 계산해 포스터 결과 파일과 행 단위로 같은지 먼저 확인하고(최대 차이 1e-6 넘으면 멈춤), 브라우저 계산식과 CatBoost 예측이 같은지도 확인합니다.
- 입력 만들기: 전일 값은 하루 전 일평균(강수량은 일합), 3·7일 창은 전일까지 3·7일 평균(강수는 합)이고 3일 창은 2일 이상, 7일 창은 5일 이상 자료가 있을 때만 계산합니다. 학생 원본 코드(gpr_pipeline.py)가 없어, 학생 결과와 행 단위로 맞는 규칙을 찾아 쓴 것입니다.
- `--public`: 공개용. 현장 계측 셀 자료(`survey_cells.json`)를 만들지 않고, 있으면 지웁니다. 공간 비교용 `survey_rel.json`은 공개본에도 들어가지만 실측 값이 아니라 조사일 안 상대 순위만 담고, `loso_scores.json`의 조사일 관측 평균도 공개본에서는 뺍니다. **공개 저장소에 올릴 때는 항상 이 옵션을 씁니다.**
- `--public` 없이 실행하면 `data/survey_cells.json`이 생기고, 조사일 지도 오른쪽에 수표면 관측과 조사일 제외 예측(100 m 셀 평균)이 나란히 나옵니다. 팀 안에서 내 컴퓨터로 볼 때만 씁니다.
- 다른 위치에서 실행할 때: `python scripts/build_data.py --public --root "D:/김동현/석사/수업/26-2/캡스톤디자인"`

## 지도 자료 다시 만들기(basin.json)

```bash
python scripts/build_basin.py
```

- 하천·호소 수면과 댐·보 위치는 OpenStreetMap(© OpenStreetMap contributors, ODbL)에서 받아 단순화한 `scripts/geo/*.txt`를 씁니다.
- 팔당호 수질측정망 5곳은 `data/lake_geometry.json`의 자료 좌표입니다. 기상관측소(양평 ASOS·경기광주 AWS·청평 AWS)는 기상청 관측지점정보의 좌표입니다. 자동측정망 3곳은 원자료에 좌표가 없어 도로명주소의 건물번호를 OpenStreetMap 도로 위 주변 주소 지점 사이에 보간해 위치를 잡았습니다(정밀도 「주소」, 오차 100 m 안팎).
- **유역 경계**: 중권역(또는 표준유역) shp를 주면 북한강·남한강·경안천·팔당호 직접 유역으로 묶어 「유역도」 카드가 나타납니다.

```bash
python scripts/build_basin.py --basin-shp "C:/Users/<사용자>/한강중권역/<파일>.shp" --name-field <이름 열>
```

## GitHub에 올리고 배포하기

`capstone` 저장소는 비공개로 두고, 이 대시보드만 별도의 **공개 저장소**에 올립니다. 공개 저장소에서는 GitHub Pages를 무료로 쓸 수 있습니다.

### 1. 공개 저장소 만들기

GitHub 오른쪽 위 **+ → New repository**에서 만듭니다.

- **Owner**: `MyongjiUniv`(조직에 저장소를 만들 권한이 있을 때) 또는 개인 계정
- **Repository name**: 예) `paldang-temp-dashboard`
- **Public** 선택, README·.gitignore·license 추가는 끕니다.

### 2. 파일 올리기

웹에서 올릴 때: 새 저장소 첫 화면의 **uploading an existing file** 링크(또는 `https://github.com/<계정>/<저장소>/upload/main`)를 엽니다. `대시보드` 폴더 *안의* `index.html`, `README.md`, `assets`, `data`, `scripts`를 끌어다 놓고 **Commit changes**를 누릅니다. `data` 폴더에 `survey_cells.json`이 있으면 빼고 올립니다.

명령줄로 올릴 때:

```bash
cd 대시보드
git init
git add .
git commit -m "팔당호 수온 예측 대시보드"
git branch -M main
git remote add origin https://github.com/<계정>/<저장소>.git
git push -u origin main
```

`.gitignore`가 `data/survey_cells.json`을 막아 줍니다.

### 3. GitHub Pages 켜기

저장소 **Settings → Pages → Build and deployment**에서

- **Source**: Deploy from a branch
- **Branch**: `main`, 폴더 `/(root)` → **Save**

1~2분 뒤 `https://<계정>.github.io/<저장소>/`에서 열립니다. 조직 저장소라면 `https://myongjiuniv.github.io/<저장소>/` 입니다. 진행 상황은 **Actions** 탭의 "pages build and deployment"에서 볼 수 있습니다.

### 자료를 고친 뒤

`python scripts/build_data.py --public`으로 `data/`를 다시 만들고, 바뀐 `data/*.json`을 같은 방법으로 다시 올리면 몇 분 뒤 사이트에 반영됩니다. 예전 수온 전용판의 `data/model_trees.json`, `scores.json`, `test_diff.json`, `survey_scores.json`, `model_comparison.json`은 더 이상 쓰지 않으니 저장소에서 지워도 됩니다.

## 모형과 계산 메모

- **브라우저 계산**: 나무마다 분기 4개를 `입력값(float32) > 경계값`으로 비교해 잎 번호를 구하고, 잎 값의 합에 기준값을 더합니다. 결측 입력은 가장 낮은 값처럼 처리합니다(CatBoost `nan_mode=Min`).
- **09~17시 평균**: 시각 입력이 조사선이 시간대별로 다른 구역을 지난 영향과 섞여 학습될 수 있어, 지도와 시계열은 09~17시 매시 예측의 평균을 보여줍니다.
- **조사일·측정망 관측일**의 지도와 측정망 선은 학습 자료에 맞춘 값이라 실제보다 좋아 보입니다. 성능은 개발검증(12~14차)과 조사일 제외 검증(1~18차) 점수로 봅니다.
- 개발검증 점수는 F4 입력 38개가 모두 있는 같은 관측행(수온 51,826행, EC 51,822행)에서 계산합니다. 포스터 값과 같습니다.
- 측정망 지점의 「개발검증 기간 RMSE」는 1~11차 기간으로 학습한 개발검증 모형(미팅자료/결과의 CatBoost F3·F4)의 측정망 예측으로 계산합니다.

## 외부 자원

- Pretendard 글꼴(cdn.jsdelivr.net, SIL OFL). 못 받으면 Noto Sans KR → 시스템 글꼴로 보입니다.
- d3 7.9.0 (cdn.jsdelivr.net), Noto Sans KR·Noto Serif KR (Google Fonts). 인터넷 연결이 없으면 d3를 받지 못해 그래프가 그려지지 않습니다.
- 지도 하천·호소 수면: © OpenStreetMap contributors (ODbL).
