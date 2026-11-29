"""Lee una partitura impresa y toca las notas con un marcador azul en el dedo.

Controles: ESPACIO captura, 4 clics en las esquinas, ENTER analiza, R reinicia, Q sale.
Requiere OpenCV, NumPy y los módulos core/audio de ScoreVision.
"""

import tempfile
import time
from pathlib import Path

import cv2 as cv
import numpy as np

from scorevision_core import analizar_partitura, dibujar_resultado
from scorevision_audio import guardar_wav, renderizar

try:
    import winsound
except ImportError:
    winsound = None

CAMARA = 0
BPM = 100
ESPERA_MS = 350
AZUL_MIN = np.array([95, 85, 60])
AZUL_MAX = np.array([130, 255, 255])
VENTANA = "ScoreVision Touch - Camara"

# El orden de los puntos es importante para la transformación de perspectiva.
PUNTOS = ["superior izquierda", "superior derecha", "inferior derecha", "inferior izquierda"]

#Con esta función le damos a OpenCv 4 puntos de la fotografía y así el indicamos donde deberían estar si viéramos el papel de frente
def enderezar(foto, esquinas):
    puntos = np.float32(esquinas)
    arriba = np.linalg.norm(puntos[1] - puntos[0])
    abajo = np.linalg.norm(puntos[2] - puntos[3])
    izquierda = np.linalg.norm(puntos[3] - puntos[0])
    derecha = np.linalg.norm(puntos[2] - puntos[1])

    ancho = int(max(arriba, abajo))
    alto = int(max(izquierda, derecha))
    if ancho < 120 or alto < 100:
        raise ValueError("Las esquinas estan demasiado juntas")

    # Mantiene la proporción; amplía las capturas pequeñas para el detector de notas.
    escala = max(1.0, min(2.5, 1200 / ancho))
    ancho = int(ancho * escala)
    alto = int(alto * escala)

    destino = np.float32([
        [0, 0], [ancho - 1, 0], [ancho - 1, alto - 1], [0, alto - 1]
    ])
    H = cv.getPerspectiveTransform(puntos, destino)
    #Usamos el warp porque utiliza esa transformación para generar una imagén rectificada
    imagen = cv.warpPerspective(foto, H, (ancho, alto), borderValue=(255, 255, 255))
    return imagen, H
#Así tenemos pentagramas horizontales antes de buscar las notas

def preparar_imagen(foto):
    gris = cv.cvtColor(foto, cv.COLOR_BGR2GRAY)

    #Estima la iluminación irregular del papel y la compensa
    fondo = cv.GaussianBlur(gris, (0, 0), 35)
    normalizada = cv.divide(gris, fondo, scale=255)
    _, preparada = cv.threshold(normalizada, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU)
    return preparada


#Para detectar el marcador en el dedo
def encontrar_marcador(fotograma):
    #Así seprarmos el tono de color de su brillo y saturación
    hsv = cv.cvtColor(fotograma, cv.COLOR_BGR2HSV)
    #Los pixeles azules se vuelven blancos, el resto negros
    mascara = cv.inRange(hsv, AZUL_MIN, AZUL_MAX)
    kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, (5, 5))
    #Apertura elimina pequeñas manchas y cierre une los pequeños huecos
    mascara = cv.morphologyEx(mascara, cv.MORPH_OPEN, kernel)
    mascara = cv.morphologyEx(mascara, cv.MORPH_CLOSE, kernel)

    #Encontramos el contorno de las regiones azules, mayor area
    contornos, _ = cv.findContours(mascara, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)
    if not contornos:
        return None

    contorno = max(contornos, key=cv.contourArea)
    if cv.contourArea(contorno) < 45:
        return None

    momentos = cv.moments(contorno)
    if momentos["m00"] == 0:
        return None
    x = momentos["m10"] / momentos["m00"]
    y = momentos["m01"] / momentos["m00"]
    return (float(x), float(y))


def encontrar_nota(posicion, notas, d):
    x, y = posicion
    mejor = None
    distancia_minima = 1.0

    for nota in notas:
        if nota["tipo"].startswith("silencio"):
            continue
        dx = (x - nota["cx"]) / (1.2 * d)
        dy = (y - nota["cy"]) / (0.9 * d)
        distancia = dx * dx + dy * dy
        if distancia < distancia_minima:
            distancia_minima = distancia
            mejor = nota
    return mejor


def id_nota(nota):
    if nota is None:
        return None
    if nota["acorde_id"] is not None:
        return ("acorde", nota["acorde_id"])
    return ("nota", nota["etiqueta"], nota["cx"], nota["cy"])


def tocar_nota(nota, todas):
    grupo = [nota]
    if nota["acorde_id"] is not None:
        grupo = [n for n in todas if n["acorde_id"] == nota["acorde_id"]]

    nombres = ", ".join(n["altura"] for n in grupo)
    print("Tocando:", nombres)
    if winsound is None:
        print("La reproduccion requiere Windows. La deteccion funciona igualmente.")
        return

    audio = renderizar([dict(n) for n in grupo], BPM)
    carpeta = Path(tempfile.gettempdir())
    # Alterna entre dos nombres de archivo para no sobrescribir el que está sonando
    tocar_nota.turno = 1 - getattr(tocar_nota, "turno", 0)
    ruta = carpeta / f"scorevision_touch_{tocar_nota.turno}.wav"
    winsound.PlaySound(None, 0)
    guardar_wav(audio, ruta)
    winsound.PlaySound(str(ruta), winsound.SND_FILENAME | winsound.SND_ASYNC)


def ajustar_vista(imagen, ancho_max=1050, alto_max=780):
    escala = min(1.0, ancho_max / imagen.shape[1], alto_max / imagen.shape[0])
    if escala < 1:
        imagen = cv.resize(imagen, None, fx=escala, fy=escala, interpolation=cv.INTER_AREA)
    return imagen, escala


def main():
    camara = cv.VideoCapture(CAMARA, cv.CAP_DSHOW)
    if not camara.isOpened():
        camara.release()
        camara = cv.VideoCapture(CAMARA)
    if not camara.isOpened():
        print("No se ha podido abrir la camara. Comprueba que no la use otra aplicacion.")
        return

    camara.set(cv.CAP_PROP_FRAME_WIDTH, 1920)
    camara.set(cv.CAP_PROP_FRAME_HEIGHT, 1080)
    salida = Path(__file__).resolve().parent / "resultados_touch"
    salida.mkdir(exist_ok=True)

    estado = {
        "foto": None, "puntos": [], "H": None, "notas": [], "dist": None,
        "escala": 1.0, "candidata": None, "desde": 0.0,
        "ultima": None, "fuera_desde": None, "seleccionada": None,
    }

    def al_click(evento, x, y, flags, param):
        if evento != cv.EVENT_LBUTTONDOWN or estado["foto"] is None:
            return
        if estado["H"] is not None or len(estado["puntos"]) >= 4:
            return
        estado["puntos"].append([x / estado["escala"], y / estado["escala"]])
        print(f"Esquina {len(estado['puntos'])}/4: {PUNTOS[len(estado['puntos'])-1]}")

    cv.namedWindow(VENTANA, cv.WINDOW_AUTOSIZE)
    ventana_notas = False
    cv.setMouseCallback(VENTANA, al_click)
    print("SPACE: capturar | 4 clics: esquinas | ENTER: analizar | R: reiniciar | Q: salir")

    try:
        while True:
            ok, frame = camara.read()
            if not ok:
                print("No se recibe imagen de la camara")
                break

            if estado["foto"] is None or estado["H"] is not None:
                vista = frame.copy()
            else:
                vista = estado["foto"].copy()

            if estado["foto"] is None:
                mensaje = "Situa la partitura y pulsa ESPACIO"
            elif estado["H"] is None:
                for i, (x, y) in enumerate(estado["puntos"]):
                    cv.circle(vista, (int(x), int(y)), 10, (0, 0, 255), -1)
                    cv.putText(vista, str(i + 1), (int(x) + 14, int(y)),
                               cv.FONT_HERSHEY_SIMPLEX, 1, (0, 0, 255), 2)
                if len(estado["puntos"]) < 4:
                    mensaje = f"Marca esquina {len(estado['puntos'])+1}/4: {PUNTOS[len(estado['puntos'])]}"
                else:
                    mensaje = "Pulsa ENTER para analizar (R para repetir)"
            else:
                mensaje = "Acerca la pegatina AZUL a una nota. R: reiniciar / Q: salir"
                marcador = encontrar_marcador(frame)
                ahora = time.monotonic() * 1000
                nota = None

                if marcador is not None:
                    punto = np.float32([[marcador]])
                    #Una vez tenemos la posición del marcador en la cámara, relacionamos con la nota
                    posicion = cv.perspectiveTransform(punto, estado["H"])[0][0]
                    #Distancia entre la nota y el marcador
                    nota = encontrar_nota(posicion, estado["notas"], estado["dist"])
                    cv.circle(vista, (int(marcador[0]), int(marcador[1])), 13, (0, 255, 0), 3)

                clave = id_nota(nota)
                if clave is None:
                    estado["candidata"] = None
                    if estado["fuera_desde"] is None:
                        estado["fuera_desde"] = ahora
                    if ahora - estado["fuera_desde"] > 300:
                        estado["ultima"] = None
                else:
                    estado["fuera_desde"] = None
                    if clave != estado["candidata"]:
                        estado["candidata"] = clave
                        estado["desde"] = ahora
                    elif ahora - estado["desde"] >= ESPERA_MS and clave != estado["ultima"]:
                        tocar_nota(nota, estado["notas"])
                        estado["ultima"] = clave
                        estado["seleccionada"] = nota["altura"]

                if estado["seleccionada"]:
                    cv.putText(vista, "Ultima nota: " + estado["seleccionada"], (25, 95),
                               cv.FONT_HERSHEY_SIMPLEX, 0.85, (0, 0, 255), 2)

            vista, estado["escala"] = ajustar_vista(vista)
            cv.rectangle(vista, (0, 0), (vista.shape[1], 46), (28, 28, 28), -1)
            cv.putText(vista, mensaje, (14, 30), cv.FONT_HERSHEY_SIMPLEX,
                       0.6, (255, 255, 255), 2)
            cv.imshow(VENTANA, vista)
            tecla = cv.waitKey(25) & 0xFF

            if tecla in (ord("q"), 27):
                break
            if tecla == ord("r"):
                estado["foto"] = None
                estado["puntos"] = []
                estado["H"] = None
                estado["notas"] = []
                estado["ultima"] = None
                estado["seleccionada"] = None
                if ventana_notas:
                    cv.destroyWindow("ScoreVision Touch - Notas")
                    ventana_notas = False
                print("Calibracion reiniciada")
            if tecla == 32 and estado["foto"] is None:
                estado["foto"] = frame.copy()
                estado["puntos"] = []
                print("Foto congelada. Selecciona las cuatro esquinas del PAPEL.")
            #Y ahora ya utilizamos los otros archivos py para que encuentre las notas y después suene
            if tecla in (13, 10) and estado["foto"] is not None and len(estado["puntos"]) == 4 and estado["H"] is None:
                try:
                    enderezada, H = enderezar(estado["foto"], estado["puntos"])
                    preparada = preparar_imagen(enderezada)
                    resultado = analizar_partitura(preparada)
                except (ValueError, cv.error) as e:
                    print("No se ha podido leer la partitura:", e)
                    print("Pulsa R y prueba con la hoja mejor iluminada y mas cerca.")
                    continue

                estado["H"] = H
                estado["notas"] = resultado["notas"]
                estado["dist"] = resultado["dist_media"]
                cv.imwrite(str(salida / "escaneada.png"), enderezada)
                cv.imwrite(str(salida / "preparada.png"), preparada)
                dibujada = dibujar_resultado(preparada, resultado["notas"], resultado["dist_media"])
                cv.imwrite(str(salida / "detecciones.png"), dibujada)
                cv.namedWindow("ScoreVision Touch - Notas", cv.WINDOW_AUTOSIZE)
                ventana_notas = True
                cv.imshow("ScoreVision Touch - Notas", ajustar_vista(dibujada)[0])
                print("Partitura reconocida:", len(resultado["notas"]), "simbolos")
                print("Imagenes guardadas en:", salida)
                print("Pon el marcador azul sobre una cabeza musical y mantenlo 0.35 s")
    finally:
        camara.release()
        if winsound is not None:
            winsound.PlaySound(None, 0)
        cv.destroyAllWindows()


if __name__ == "__main__":
    main()
