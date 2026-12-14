# 기타관리 07 — FBC 사전계산기

## 개요

발주 전에 제품 사이즈·무게·카톤 사이즈·총 발주 수량을 입력하면 **카톤당 개수, 총 카톤 수, 파레트 수**를 자동 계산하고 세 가지 배송 방법(일반택배·밀크런택배·밀크런파레트)의 비용을 비교한다. FBC 발주 수량을 파레트 단위에 맞춰 최적화하는 안내도 제공한다.

---

## 데이터 소스

입력값 전용 UI. 외부 저장소 없음. `useMemo` 로 실시간 계산.

| 소스 파일 | `src/pages/FbcPalletCalculator.jsx` |

---

## 상수 정의 (`FbcPalletCalculator.jsx:4-11`)

```js
const COST_NORMAL        = 8050;    // 일반택배 (카톤당, 원)
const COST_MILKRUN_BOX   = 6400;    // 밀크런 택배 (카톤당, 원)
const COST_MILKRUN_PALLET = 66880;  // 밀크런 파레트 (파레트당, 원)
const CARTON_WEIGHT_LIMIT = 20;     // 카톤 최대 허용 무게 (kg)
const PALLET_FLOOR       = 110;     // 파레트 바닥 가로/세로 (cm, 1100mm)
const PALLET_BASE        = 15;      // 깔판 높이 (cm, 150mm)
const PALLET_TOTAL_H     = 170;     // 파레트 최대 총 높이 (cm, 1700mm)
const PALLET_STACK_H     = PALLET_TOTAL_H - PALLET_BASE; // = 155cm (적재 가능 높이)
```

---

## 계산 로직

### 1단계 — 카톤당 개수 결정 (`FbcPalletCalculator.jsx:84-122`)

#### 무게 기준

```
qtyByWeight = floor(CARTON_WEIGHT_LIMIT / unitWeight)
            = floor(20 / 제품1개무게)
```

제품 1개 무게가 20kg 초과이면 에러 반환.

#### 사이즈 기준 (`itemsPerCarton`, `FbcPalletCalculator.jsx:37-69`)

제품(pw×pd×ph)을 카톤(cw×cd×ch) 안에 **회전+혼합 배치**로 최대한 채우는 수를 계산하는 블록 분할 휴리스틱.

6가지 방향(orientation):
```
[pw,pd,ph], [pw,ph,pd], [pd,pw,ph],
[pd,ph,pw], [ph,pw,pd], [ph,pd,pw]
```

재귀 함수 `maxFit(W, D, H)`:
```
// 각 방향에 대해
nx = floor(W / a),  ny = floor(D / b),  nz = floor(H / c)
main = nx × ny × nz  // 주 블록에 들어가는 수

// 주 블록을 배치한 후 남는 3개 직육면체 영역을 재귀로 채움
total = main
      + maxFit(W - usedW, D, H)       // 가로 나머지 영역
      + maxFit(usedW, D - usedD, H)   // 세로 나머지 영역
      + maxFit(usedW, usedD, H - usedH) // 높이 나머지 영역

// 메모이제이션: key = "W.3f,D.3f,H.3f"
```

#### 최종 카톤당 개수

```
// 사이즈 입력 있으면: 무게/사이즈 중 더 작은 값 (병목 기준)
qtyPerCarton = min(qtyByWeight, qtyBySize)

// 사이즈 입력 없으면: 무게 기준만
qtyPerCarton = qtyByWeight
```

제약 판별:
- `qtyByWeight < qtyBySize` → `'weight'` (무게 제한으로 결정)
- `qtyBySize < qtyByWeight` → `'size'` (사이즈 제한으로 결정)
- 같으면 → `'both'`
- 사이즈 미입력 → `'weight-only'`

---

### 2단계 — 총 카톤 수 (`FbcPalletCalculator.jsx:124-126`)

```
cartonWeight = qtyPerCarton × unitWeight   // 카톤 1개 무게
cartonCount  = ceil(totalQty / qtyPerCarton)
```

---

### 3단계 — 파레트당 카톤 수 (`cartonsPerPallet`, `FbcPalletCalculator.jsx:19-34`)

6가지 방향(카톤을 파레트에 세우는 방향)에서 최대값 선택:

```
// 파레트 바닥 110×110cm, 적재 높이 155cm
orientations = [
  [w,d,h], [d,w,h],   // h가 쌓이는 방향
  [w,h,d], [h,w,d],   // d가 쌓이는 방향
  [d,h,w], [h,d,w],   // w가 쌓이는 방향
]

for each [bw, bd, bh]:
  perLayer = floor(PALLET_FLOOR / bw) × floor(PALLET_FLOOR / bd)
  layers   = floor(PALLET_STACK_H / bh)   // = floor(155 / bh)
  count    = perLayer × layers

best = max(count across all orientations)
```

직접 입력값(`perPalletInput`)이 있으면 자동 추정값 대신 사용.

---

### 4단계 — 총 파레트 수

```
palletCount = ceil(cartonCount / perPalletUsed)
```

`perPalletUsed = perPalletInput > 0 ? perPalletInput : perPalletEstimate`

---

### 5단계 — 비용 계산 (`FbcPalletCalculator.jsx:135-148`)

```
costNormal     = cartonCount × COST_NORMAL       = cartonCount × 8,050
costMilkBox    = cartonCount × COST_MILKRUN_BOX  = cartonCount × 6,400
costMilkPallet = palletCount × COST_MILKRUN_PALLET = palletCount × 66,880
```

**최저가 비교**: 일반택배와 밀크런파레트 중에서만 비교 (밀크런택배 제외).

---

### 6단계 — 발주량 최적화 안내 (`FbcPalletCalculator.jsx:153-173`)

```
unitsFor1Pallet = perPalletUsed × qtyPerCarton  // 파레트 1개를 채우는 제품 수

// 케이스 A: 1파레트도 못 채움 (cartonCount < perPalletUsed)
"현재 발주량으론 1파레트를 못 채웁니다 (카톤 {cartonCount}/{perPalletUsed}개).
 1파레트 = 제품 {unitsFor1Pallet}개 → +{unitsFor1Pallet - totalQty}개"

// 케이스 B: 마지막 파레트가 덜 참 (cartonCount % perPalletUsed !== 0)
nextFullCartons = ceil(cartonCount / perPalletUsed) × perPalletUsed
nextFullUnits   = nextFullCartons × qtyPerCarton
"마지막 파레트가 덜 찼습니다. 총 {nextFullUnits}개 발주하면 파레트 {palletCount}개를 꽉 채웁니다 (+{nextFullUnits - totalQty}개)"
```

---

## 입출력 예시

**입력**:
- 제품 사이즈: 10×8×5 cm
- 카톤 사이즈: 50×40×30 cm
- 제품 1개 무게: 0.4 kg
- 총 발주 수량: 500개

**계산**:

| 단계 | 계산 | 결과 |
|---|---|---|
| 무게 기준 | floor(20 / 0.4) | 50개/카톤 |
| 사이즈 기준 | itemsPerCarton(10,8,5, 50,40,30) | (사이즈 여유 충분시 50개 이상) |
| qtyPerCarton | min(50, 사이즈기준) | 50개 |
| cartonWeight | 50 × 0.4 | 20.0 kg |
| cartonCount | ceil(500 / 50) | 10 카톤 |
| perPalletEstimate | cartonsPerPallet(50,40,30) | 계산값 |
| costNormal | 10 × 8,050 | 80,500원 |
| costMilkBox | 10 × 6,400 | 64,000원 |
| costMilkPallet | palletCount × 66,880 | 파레트 수에 따라 |

---

## UI 화면 구성

1. **입력 그리드**
   - 제품 1개 사이즈 (가로·세로·높이 cm, 선택)
   - 1카톤 사이즈 (가로·세로·높이 cm, 필수)
   - 제품 1개당 무게 (kg, 필수)
   - 총 발주 수량 (개, 필수)
   - 파레트당 카톤 수 직접 입력 (선택, 비우면 자동 추정)

2. **결과 요약 카드 4개** — 카톤당 개수, 총 카톤 수, 파레트당 카톤(자동/수동), 총 파레트 수

3. **제약 안내 메시지** — 무게/사이즈/weight-only 중 어떤 제약으로 결정됐는지

4. **비용 비교 카드 3개** — 일반택배, 밀크런택배, 밀크런파레트 (최저가 초록 테두리)

5. **발주 최적화 안내** — 파레트 채움 기준 추천 발주량

---

## 포팅 메모

- 외부 의존성 없음 (저장 없이 순수 계산).
- `itemsPerCarton`의 재귀 메모이제이션 키는 소수점 3자리 고정 문자열(`toFixed(3)`) — 부동소수점 오차 방지.
- 최저가 비교에서 밀크런택배(`milkBox`)는 의도적으로 제외 (`cheapestPool` 필터, `FbcPalletCalculator.jsx:146`). 밀크런택배는 참고용으로만 표시.
- `cartonsPerPallet` 는 단일 방향(회전은 하되 혼합 배치 없음)으로 계산 — `itemsPerCarton`과 달리 재귀 없음.
- 파레트 적재 높이 155cm = 총 170cm − 깔판 15cm. 이 수치가 변경되면 `PALLET_BASE`, `PALLET_TOTAL_H` 상수 수정.
