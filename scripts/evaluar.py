"""
Evaluación completa de ScoreVision contra el ground truth del dataset sintético.

Calcula:
  1. Detección de cabezas: precisión, recall y F1 (¿encuentra las notas que hay?).
  2. De las notas encontradas: acierto de altura, de figura, de puntillo y de duración.
  3. Matriz de confusión de figuras (incluye la fila/columna "no detectada").
  4. Resultados por nivel de dificultad y por imagen.
  5. Tiempo de análisis por imagen.

Guarda en la carpeta ../resultados:
  resultados_por_imagen.csv, resumen.json, matriz_confusion.csv
  y las gráficas matriz_confusion.png y aciertos_por_imagen.png

Uso:
    python evaluar_completo.py                 (usa ../datasets/MiniDataset_7)
    python evaluar_completo.py "ruta/al/dataset"
"""
import csv
import json
import sys
import time
from pathlib import Path

import cv2 as cv
import numpy as np

from scorevision_core import analizar_partitura

AQUI = Path(__file__).resolve().parent
DATASET = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else AQUI.parent / "datasets" / "MiniDataset_7"
SALIDA = AQUI.parent / "resultados"
SALIDA.mkdir(exist_ok=True)

# Orden de las clases en la matriz de confusión
CLASES = ["redonda", "blanca", "negra", "corchea", "semicorchea",
          "silencio_blanca", "silencio_negra", "silencio_corchea"]
NO_DET = "no detectada"
PULSOS = {"redonda": 4, "blanca": 2, "negra": 1, "corchea": 0.5, "semicorchea": 0.25,
          "silencio_redonda": 4, "silencio_blanca": 2, "silencio_negra": 1, "silencio_corchea": 0.5}

# Nivel de dificultad de cada imagen (lo escribe generar_dataset.py)
niveles = {}
resumen_dataset = DATASET / "resumen.json"
if resumen_dataset.exists():
    niveles = {p["imagen"]: p["nivel"] for p in json.load(open(resumen_dataset, encoding="utf-8"))}


def emparejar(gt, det, d):
    """Empareja cada fila del ground truth con la detección más cercana.
    Una nota está 'encontrada' si su cabeza está a menos de 0,4·d en x e y.
    Un silencio se busca con más margen (0,8·d en x, 2·d en y), porque su 'centro'
    es el de la caja y no el de una cabeza. Cada detección se usa una sola vez."""
    libres = list(range(len(det)))
    parejas = []
    for r in gt:
        es_sil = r["clase"] == "silencio"
        tx, ty = (0.8 * d, 2 * d) if es_sil else (0.4 * d, 0.4 * d)
        mejor, dist_mejor = None, None
        for k in libres:
            n = det[k]
            if n["tipo"].startswith("silencio") != es_sil:
                continue
            dx, dy = abs(n["cx"] - int(r["x_cabeza"])), abs(n["cy"] - int(r["y_cabeza"]))
            if dx < tx and dy < ty and (mejor is None or dx + dy < dist_mejor):
                mejor, dist_mejor = k, dx + dy
        if mejor is not None:
            libres.remove(mejor)
            parejas.append((r, det[mejor]))
        else:
            parejas.append((r, None))
    sobrantes = [det[k] for k in libres]      # detecciones que no son nada: falsos positivos
    return parejas, sobrantes


# Solo las imágenes que tienen su CSV de solución (una foto suelta sin CSV se ignora)
imagenes = sorted(p for p in DATASET.glob("*.png") if p.with_suffix(".csv").exists())
sin_csv = sorted(p.name for p in DATASET.glob("*.png") if not p.with_suffix(".csv").exists())
if sin_csv:
    print("Se ignoran (no tienen CSV de solución):", ", ".join(sin_csv), "\n")
if not imagenes:
    sys.exit(f"No encuentro imágenes PNG en {DATASET}")

matriz = {(a, b): 0 for a in CLASES + [NO_DET] for b in CLASES + [NO_DET]}
filas, tiempos = [], []
T = dict(gt=0, encontradas=0, falsas=0, altura=0, figura=0, todo=0, punt_gt=0, punt_ok=0,
         duracion=0, pentagramas_gt=0, pentagramas_ok=0)

for png in imagenes:
    imagen = cv.imread(str(png), cv.IMREAD_GRAYSCALE)
    gt = list(csv.DictReader(open(png.with_suffix(".csv"), encoding="utf-8")))
    n_pent_gt = len({r["pentagrama"] for r in gt})

    t0 = time.perf_counter()
    res = analizar_partitura(imagen)
    tiempos.append(time.perf_counter() - t0)

    det, d = res["notas"], res["dist_media"]
    parejas, sobrantes = emparejar(gt, det, d)

    enc = [(r, n) for r, n in parejas if n is not None]
    altura_ok = [(r, n) for r, n in enc if r["clase"] == "silencio" or n["altura"] == r["altura"]]
    figura_ok = [(r, n) for r, n in enc if n["tipo"] == r["tipo"]]
    todo_ok = [(r, n) for r, n in enc if n["tipo"] == r["tipo"]
               and (r["clase"] == "silencio" or n["altura"] == r["altura"])
               and bool(n.get("puntillo")) == (r["puntillo"] == "1")]
    punt_gt = [(r, n) for r, n in enc if r["puntillo"] == "1"]
    punt_ok = [(r, n) for r, n in punt_gt if n.get("puntillo")]
    dur_ok = [(r, n) for r, n in enc
              if abs(PULSOS.get(n["tipo"], 0) * (1.5 if n.get("puntillo") else 1)
                     - float(r["duracion_pulsos"])) < 1e-6]

    for r, n in parejas:
        matriz[(r["tipo"], n["tipo"] if n else NO_DET)] += 1
    for n in sobrantes:
        matriz[(NO_DET, n["tipo"])] += 1

    fila = dict(imagen=png.stem, nivel=niveles.get(png.name, ""), d=d,
                pentagramas=f"{len(res['pentagramas'])}/{n_pent_gt}",
                figuras=len(gt), encontradas=len(enc), falsas=len(sobrantes),
                altura_ok=len(altura_ok), figura_ok=len(figura_ok), todo_ok=len(todo_ok),
                tiempo_ms=round(tiempos[-1] * 1000, 1))
    filas.append(fila)
    for k, v in dict(gt=len(gt), encontradas=len(enc), falsas=len(sobrantes), altura=len(altura_ok),
                     figura=len(figura_ok), todo=len(todo_ok), punt_gt=len(punt_gt),
                     punt_ok=len(punt_ok), duracion=len(dur_ok), pentagramas_gt=n_pent_gt,
                     pentagramas_ok=min(len(res["pentagramas"]), n_pent_gt)).items():
        T[k] += v
    print(f"{png.stem:42s} encontradas {len(enc):3d}/{len(gt):3d}  falsas {len(sobrantes):2d}"
          f"  todo bien {len(todo_ok):3d}  ({fila['tiempo_ms']} ms)")

# ---------------------------------------------------------------- métricas globales
prec = T["encontradas"] / (T["encontradas"] + T["falsas"])
rec = T["encontradas"] / T["gt"]
resumen = {
    "imagenes": len(imagenes),
    "pentagramas_detectados": f"{T['pentagramas_ok']}/{T['pentagramas_gt']}",
    "figuras_gt": T["gt"],
    "deteccion": {"precision": prec, "recall": rec, "f1": 2 * prec * rec / (prec + rec),
                  "encontradas": T["encontradas"], "falsas": T["falsas"]},
    "sobre_las_encontradas": {
        "altura": T["altura"] / T["encontradas"],
        "figura": T["figura"] / T["encontradas"],
        "duracion": T["duracion"] / T["encontradas"],
        "puntillos": f"{T['punt_ok']}/{T['punt_gt']}",
    },
    "todo_correcto_sobre_el_total": T["todo"] / T["gt"],
    "tiempo_ms": {"media": 1000 * float(np.mean(tiempos)), "max": 1000 * float(np.max(tiempos))},
}
por_nivel = {}
for f in filas:
    a = por_nivel.setdefault(f["nivel"] or "-", dict(figuras=0, encontradas=0, falsas=0, todo_ok=0))
    for k in a:
        a[k] += f[k]
resumen["por_nivel"] = {k: {**v, "recall": v["encontradas"] / v["figuras"],
                            "todo_correcto": v["todo_ok"] / v["figuras"]} for k, v in por_nivel.items()}

json.dump(resumen, open(SALIDA / "resumen.json", "w", encoding="utf-8"), indent=2, ensure_ascii=False)
with open(SALIDA / "resultados_por_imagen.csv", "w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=list(filas[0]))
    w.writeheader()
    w.writerows(filas)
with open(SALIDA / "matriz_confusion.csv", "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["real \\ detectada"] + CLASES + [NO_DET])
    for a in CLASES + [NO_DET]:
        w.writerow([a] + [matriz[(a, b)] for b in CLASES + [NO_DET]])

print("\n" + json.dumps(resumen, indent=2, ensure_ascii=False))

# ---------------------------------------------------------------- gráficas
try:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.colors import LinearSegmentedColormap

    NOCHE, GRIS, LINEA = "#1A1540", "#6B6790", "#D3CFEA"
    plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 9, "text.color": NOCHE,
                         "axes.labelcolor": NOCHE, "xtick.color": NOCHE, "ytick.color": NOCHE})
    nombres = {"redonda": "redonda", "blanca": "blanca", "negra": "negra", "corchea": "corchea",
               "semicorchea": "semicorchea", "silencio_blanca": "sil. blanca",
               "silencio_negra": "sil. negra", "silencio_corchea": "sil. corchea", NO_DET: "no detectada"}
    eje = CLASES + [NO_DET]
    M = np.array([[matriz[(a, b)] for b in eje] for a in eje], dtype=float)
    # colores por fila (porcentaje de cada clase real), números = recuentos
    filas_tot = M.sum(axis=1, keepdims=True)
    P = np.divide(M, filas_tot, out=np.zeros_like(M), where=filas_tot > 0)
    cmap = LinearSegmentedColormap.from_list("sv", ["#FFFFFF", "#C9D2FA", "#4F6BEA", NOCHE])
    fig, ax = plt.subplots(figsize=(7.2, 6.2))
    ax.imshow(P, cmap=cmap, vmin=0, vmax=1)
    for i in range(len(eje)):
        for j in range(len(eje)):
            if M[i, j]:
                ax.text(j, i, int(M[i, j]), ha="center", va="center", fontsize=8.5,
                        color="white" if P[i, j] > 0.55 else NOCHE,
                        fontweight="bold" if i == j else "normal")
    ax.set_xticks(range(len(eje)), [nombres[c] for c in eje], rotation=40, ha="right")
    ax.set_yticks(range(len(eje)), [nombres[c] for c in eje])
    ax.set_xlabel("Lo que detecta ScoreVision")
    ax.set_ylabel("Lo que hay en la partitura")
    ax.set_xticks(np.arange(-.5, len(eje)), minor=True)
    ax.set_yticks(np.arange(-.5, len(eje)), minor=True)
    ax.grid(which="minor", color=LINEA, linewidth=0.6)
    ax.tick_params(which="minor", length=0)
    for s in ax.spines.values():
        s.set_color(LINEA)
    fig.tight_layout()
    fig.savefig(SALIDA / "matriz_confusion.png", dpi=200)
    fig.savefig(SALIDA / "matriz_confusion.pdf")

    colores_nivel = {"basico": "#2FB36D", "medio": "#4F6BEA", "dificil": "#E8365F"}
    fig, ax = plt.subplots(figsize=(8, 3.4))
    x = np.arange(len(filas))
    acierto = [100 * f["todo_ok"] / f["figuras"] for f in filas]
    ax.bar(x, acierto, color=[colores_nivel.get(f["nivel"], GRIS) for f in filas], width=0.72)
    for i, v in enumerate(acierto):
        ax.text(i, v + 1.5, f"{v:.0f}", ha="center", fontsize=7, color=NOCHE)
    ax.set_xticks(x, [f["imagen"][:2] for f in filas])
    ax.set_ylim(0, 108)
    ax.set_ylabel("% de figuras correctas")
    ax.set_xlabel("Imagen del conjunto de datos")
    for s in ["top", "right"]:
        ax.spines[s].set_visible(False)
    for s in ["left", "bottom"]:
        ax.spines[s].set_color(LINEA)
    from matplotlib.patches import Patch
    ax.legend(handles=[Patch(color=c, label=k.replace("basico", "básico").replace("dificil", "difícil"))
                       for k, c in colores_nivel.items()], frameon=False, ncol=3, loc="lower left",
              bbox_to_anchor=(0, 1.0))
    fig.tight_layout()
    fig.savefig(SALIDA / "aciertos_por_imagen.png", dpi=200)
    fig.savefig(SALIDA / "aciertos_por_imagen.pdf")
    print(f"\nGráficas guardadas en {SALIDA}")
except ImportError:
    print("\n(matplotlib no está instalado: no se generan las gráficas)")