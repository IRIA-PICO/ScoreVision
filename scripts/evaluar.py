"""Compara las notas detectadas con los CSV del dataset"""

import csv
import json
import sys
import time
from pathlib import Path

import cv2 as cv

from scorevision_core import analizar_partitura


CARPETA_SCRIPT = Path(__file__).resolve().parent
DATASET_DEFECTO = CARPETA_SCRIPT.parent / "datasets" / "MiniDataset_7"


def es_silencio(nota):
    return nota["tipo"].startswith("silencio")


def emparejar(detectadas, reales, margen_x, margen_y):
    """Busca la detección más cercana, sin usar una detección dos veces."""
    parejas = []
    indices_usados = set()

    for real in reales:
        x_real = int(real["x_cabeza"])
        y_real = int(real["y_cabeza"])
        mejor_indice = None
        mejor_distancia = float("inf")

        for i, detectada in enumerate(detectadas):
            if i in indices_usados:
                continue

            dx = abs(detectada["cx"] - x_real)
            dy = abs(detectada["cy"] - y_real)
            if dx >= margen_x or dy >= margen_y:
                continue

            distancia = dx ** 2 + dy ** 2
            if distancia < mejor_distancia:
                mejor_distancia = distancia
                mejor_indice = i

        if mejor_indice is not None:
            indices_usados.add(mejor_indice)
            parejas.append((real, detectadas[mejor_indice]))

    return parejas, indices_usados


def evaluar_imagen(ruta):
    imagen = cv.imread(str(ruta), cv.IMREAD_GRAYSCALE)
    if imagen is None:
        raise ValueError("No se ha podido abrir la imagen")

    inicio = time.perf_counter()
    resultado = analizar_partitura(imagen)
    tiempo_ms = (time.perf_counter() - inicio) * 1000

    ruta_csv = ruta.with_suffix(".csv")
    if not ruta_csv.exists():
        raise FileNotFoundError(f"Falta el CSV: {ruta_csv.name}")
    with ruta_csv.open(encoding="utf-8", newline="") as archivo:
        reales = list(csv.DictReader(archivo))

    notas_reales = [n for n in reales if n["clase"] == "nota"]
    silencios_reales = [n for n in reales if n["clase"] == "silencio"]
    notas_detectadas = [n for n in resultado["notas"] if not es_silencio(n)]
    silencios_detectados = [n for n in resultado["notas"] if es_silencio(n)]

    d = resultado["dist_media"]
    parejas, usados = emparejar(notas_detectadas, notas_reales, 0.4 * d, 0.4 * d)
    parejas_sil, usados_sil = emparejar(
        silencios_detectados, silencios_reales, 0.8 * d, 2 * d
    )

    correctas = 0
    alturas_ok = 0
    figuras_ok = 0
    puntillos_ok = 0
    puntillos_reales = 0
    puntillos_extra = 0

    for real, detectada in parejas:
        misma_altura = real["altura"] == detectada["altura"]
        misma_figura = real["tipo"] == detectada["tipo"]
        if misma_altura:
            alturas_ok += 1
        if misma_figura:
            figuras_ok += 1
        if misma_altura and misma_figura:
            correctas += 1

        tiene_puntillo = real["puntillo"] == "1"
        puntillo_detectado = bool(detectada["puntillo"])
        if tiene_puntillo:
            puntillos_reales += 1
            if puntillo_detectado:
                puntillos_ok += 1
        elif puntillo_detectado:
            puntillos_extra += 1

    sil_correctos = 0
    for real, detectado in parejas_sil:
        if real["tipo"] == detectado["tipo"]:
            sil_correctos += 1

    precision = correctas / len(notas_detectadas) if notas_detectadas else 0.0
    recall = correctas / len(notas_reales) if notas_reales else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0

    return {
        "imagen": ruta.name,
        "notas_reales": len(notas_reales),
        "notas_detectadas": len(notas_detectadas),
        "notas_localizadas": len(parejas),
        "notas_correctas": correctas,
        "alturas_correctas": alturas_ok,
        "figuras_correctas": figuras_ok,
        "falsas_detecciones": len(notas_detectadas) - len(usados),
        "notas_no_detectadas": len(notas_reales) - len(parejas),
        "notas_mal_clasificadas": len(parejas) - correctas,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
        "silencios_correctos": sil_correctos,
        "silencios_reales": len(silencios_reales),
        "silencios_falsos": len(silencios_detectados) - len(usados_sil),
        "puntillos_correctos": puntillos_ok,
        "puntillos_reales_emparejados": puntillos_reales,
        "puntillos_extra": puntillos_extra,
        "tiempo_ms": round(tiempo_ms, 1),
    }


def main():
    dataset = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else DATASET_DEFECTO
    imagenes = sorted(dataset.glob("*.png"))
    if not imagenes:
        print(f"No encuentro imágenes PNG en {dataset}")
        return

    niveles = {}
    ruta_resumen = dataset / "resumen.json"
    if ruta_resumen.exists():
        piezas = json.loads(ruta_resumen.read_text(encoding="utf-8"))
        for pieza in piezas:
            niveles[pieza["imagen"]] = pieza["nivel"]

    resultados = []
    for ruta in imagenes:
        try:
            datos = evaluar_imagen(ruta)
        except (FileNotFoundError, ValueError, KeyError, cv.error) as error:
            print(f"{ruta.name}: ERROR - {error}")
            continue

        datos["nivel"] = niveles.get(ruta.name, "sin_clasificar")
        resultados.append(datos)
        correctas = datos["notas_correctas"]
        total = datos["notas_reales"]
        print(f"{ruta.stem}: {correctas}/{total} notas, "
              f"{datos['falsas_detecciones']} falsas, "
              f"{datos['tiempo_ms']:.1f} ms")

    if not resultados:
        print("No se ha podido evaluar ninguna imagen")
        return

    carpeta_salida = CARPETA_SCRIPT / "resultados"
    carpeta_salida.mkdir(exist_ok=True)
    ruta_salida = carpeta_salida / "evaluacion.csv"
    with ruta_salida.open("w", newline="", encoding="utf-8") as archivo:
        escritor = csv.DictWriter(archivo, fieldnames=resultados[0].keys())
        escritor.writeheader()
        escritor.writerows(resultados)

    total_reales = sum(r["notas_reales"] for r in resultados)
    total_detectadas = sum(r["notas_detectadas"] for r in resultados)
    total_correctas = sum(r["notas_correctas"] for r in resultados)
    precision = total_correctas / total_detectadas if total_detectadas else 0.0
    recall = total_correctas / total_reales if total_reales else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    tiempo_medio = sum(r["tiempo_ms"] for r in resultados) / len(resultados)

    print("\nRESUMEN")
    print(f"Imágenes: {len(resultados)}/{len(imagenes)}")
    print(f"Notas correctas: {total_correctas}/{total_reales}")
    print(f"Precisión: {precision * 100:.1f}%")
    print(f"Recall: {recall * 100:.1f}%")
    print(f"F1: {f1 * 100:.1f}%")
    print(f"Tiempo medio por imagen: {tiempo_medio:.1f} ms")
    print(f"Resultados guardados en: {ruta_salida}")

    for nivel in ("basico", "medio", "dificil"):
        grupo = [r for r in resultados if r["nivel"] == nivel]
        if not grupo:
            continue
        correctas_nivel = sum(r["notas_correctas"] for r in grupo)
        reales_nivel = sum(r["notas_reales"] for r in grupo)
        print(f"{nivel}: {correctas_nivel}/{reales_nivel} notas correctas")

    print("Los porcentajes exigen que posición, altura y figura coincidan.")
    print("El puntillo se evalúa aparte y no entra en el F1 anterior.")


if __name__ == "__main__":
    main()
