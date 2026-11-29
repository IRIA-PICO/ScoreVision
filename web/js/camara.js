/* ScoreVision Touch: OpenCV.js + un marcador azul.
   No usamos modelos de manos. La cámara solo busca un color.
   Las notas ya están reconocidas por scorevision_core.py. */
"use strict";

const ScoreVisionCamara = (() => {
  const video = document.querySelector("#video-camara");
  const capa = document.querySelector("#capa-camara");
  const ctx = capa.getContext("2d");
  const camara = document.querySelector("#camara");
  const estadoTexto = document.querySelector("#camara-estado");
  const iniciarBoton = document.querySelector("#encender-camara");
  const pararBoton = document.querySelector("#apagar-camara");
  const repetirBoton = document.querySelector("#recalibrar-camara");
  const mostrarMascara = document.querySelector("#mostrar-mascara");
  const mascaraCanvas = document.querySelector("#mascara-camara");

  const captura = document.createElement("canvas");
  const ctxCaptura = captura.getContext("2d", { willReadFrequently: true });
  const nombresEsquinas = ["arriba izquierda", "arriba derecha", "abajo derecha", "abajo izquierda"];

  let cancion = null;
  let tocar = null;
  let colorDe = null;
  let flujo = null;
  let abierto = false;
  let abriendo = false;
  let opencv = null;
  let promesaOpenCV = null;
  let puntos = [];
  let H = null;
  let Hinv = null;
  let notasEnVideo = [];
  let marcador = null;
  let candidato = null;
  let desde = 0;
  let ultima = null;
  let fueraDesde = 0;
  let ultimoFrame = 0;
  let errorEnFrame = false;
  let notaCerca = null;

  function mensaje(texto) {
    estadoTexto.textContent = texto;
  }

  // OpenCV.js se descarga solamente al encender la cámara.
  function cargarOpenCV() {
    if (promesaOpenCV) return promesaOpenCV;
    promesaOpenCV = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://docs.opencv.org/4.x/opencv.js";
      script.async = true;
      script.onerror = () => reject(new Error("No se pudo descargar OpenCV.js. Comprueba la conexión."));
      script.onload = async () => {
        try {
          // Según la versión, window.cv puede ser un objeto o una promesa.
          let modulo = window.cv;
          if (modulo && typeof modulo.then === "function") modulo = await modulo;
          if (!modulo) throw new Error("OpenCV.js no ha creado el objeto cv.");
          if (typeof modulo.Mat === "function" && typeof modulo.cvtColor === "function") {
            resolve(modulo);
          } else {
            // Compatibilidad con las compilaciones antiguas de OpenCV.js.
            const limite = setTimeout(() => reject(new Error("OpenCV.js no se ha inicializado.")), 20000);
            modulo.onRuntimeInitialized = () => {
              clearTimeout(limite);
              resolve(modulo);
            };
          }
        } catch (error) {
          reject(error);
        }
      };
      document.head.appendChild(script);
    });
    // Si la descarga falla, permitimos volver a intentarla.
    promesaOpenCV = promesaOpenCV.catch(error => {
      promesaOpenCV = null;
      throw error;
    });
    return promesaOpenCV;
  }

  function mostrar(nuevaCancion, reproducirNota, funcionColor) {
    cancion = nuevaCancion;
    tocar = reproducirNota;
    colorDe = funcionColor;
    camara.hidden = false;
    if (!flujo) mensaje("Pulsa Encender cámara. Después marca 4 puntos sobre los extremos de los pentagramas.");
  }

  function ocultar() {
    detener();
    camara.hidden = true;
  }

  function cargarCancion(nuevaCancion) {
    cancion = nuevaCancion;
    if (flujo) reiniciarCalibracion();
  }

  async function encender() {
    if (abriendo || flujo) return;
    if (!cancion || !cancion.marco || cancion.marco.length !== 4) {
      mensaje("Esta canción no tiene 4 puntos de referencia. Ejecuta python exportar_web.py y vuelve a subir los datos.");
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      mensaje("El navegador no permite acceder a la cámara. Abre la web con HTTPS, como GitHub Pages.");
      return;
    }

    // En móviles el sonido debe activarse desde un clic real.
    try { Sinte.iniciar(); } catch (error) { console.warn("Audio:", error); }
    abriendo = true;
    errorEnFrame = false;
    abierto = true;
    iniciarBoton.disabled = true;
    mensaje("Abriendo la cámara trasera...");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      });
      if (!abierto) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      flujo = stream;
      video.srcObject = flujo;
      await video.play();
      if (!abierto) return;

      capa.width = video.videoWidth;
      capa.height = video.videoHeight;
      captura.width = Math.min(480, video.videoWidth);
      captura.height = Math.round(captura.width * video.videoHeight / video.videoWidth);
      pararBoton.hidden = false;
      iniciarBoton.hidden = true;
      reiniciarCalibracion();

      mensaje("Cámara abierta. Cargando OpenCV.js...");
      opencv = await cargarOpenCV();
      if (abierto) {
        if (puntos.length === 4) calibrar();
        else mensaje("OpenCV listo. Marca el punto " + (puntos.length + 1) + "/4: " + nombresEsquinas[puntos.length] + ".");
      }
    } catch (error) {
      console.error("ScoreVision cámara:", error);
      mensaje("No se ha podido iniciar: " + (error.message || error.name) + ". Revisa el permiso y la conexión.");
      detener(false);
    } finally {
      abriendo = false;
      iniciarBoton.disabled = false;
    }
  }

  function liberarH() {
    if (H) H.delete();
    if (Hinv) Hinv.delete();
    H = null;
    Hinv = null;
  }

  function detener(limpiarTexto = true) {
    abierto = false;
    if (flujo) flujo.getTracks().forEach(track => track.stop());
    flujo = null;
    video.srcObject = null;
    iniciarBoton.hidden = false;
    pararBoton.hidden = true;
    repetirBoton.hidden = true;
    puntos = [];
    marcador = null;
    notasEnVideo = [];
    candidato = ultima = notaCerca = null;
    liberarH();
    ctx.clearRect(0, 0, capa.width, capa.height);
    if (limpiarTexto) mensaje("Cámara apagada.");
  }

  function reiniciarCalibracion() {
    puntos = [];
    marcador = null;
    notasEnVideo = [];
    candidato = ultima = notaCerca = null;
    fueraDesde = 0;
    liberarH();
    repetirBoton.hidden = true;
    if (opencv) mensaje("Marca el punto 1/4: " + nombresEsquinas[0] + ".");
  }

  function transformar(p, matriz) {
    const cv = opencv;
    const origen = cv.matFromArray(1, 1, cv.CV_32FC2, [p[0], p[1]]);
    const destino = new cv.Mat();
    try {
      cv.perspectiveTransform(origen, destino, matriz);
      return [destino.data32F[0], destino.data32F[1]];
    } finally {
      origen.delete();
      destino.delete();
    }
  }

  function calibrar() {
    if (!opencv) { mensaje("OpenCV todavía se está cargando."); return; }
    const cv = opencv;
    const origen = cv.matFromArray(4, 1, cv.CV_32FC2, puntos.flat());
    const destino = cv.matFromArray(4, 1, cv.CV_32FC2, cancion.marco.flat());
    try {
      liberarH();
      H = cv.getPerspectiveTransform(origen, destino); // vídeo -> partitura
      Hinv = cv.getPerspectiveTransform(destino, origen); // partitura -> vídeo
      notasEnVideo = cancion.notas.filter(n => !n.silencio).map(n => ({
        nota: n, posicion: transformar([n.cx, n.cy], Hinv)
      }));
      repetirBoton.hidden = false;
      mensaje("¡Calibrado! Acerca la pegatina azul a una nota durante medio segundo. También puedes tocar el vídeo con el dedo.");
    } catch (error) {
      console.error(error);
      liberarH();
      puntos = [];
      mensaje("No se pudo calibrar. Prueba otra vez con cuatro puntos bien separados.");
    } finally {
      origen.delete();
      destino.delete();
    }
  }

  function enVideo(evento) {
    const rect = capa.getBoundingClientRect();
    return [
      (evento.clientX - rect.left) * capa.width / rect.width,
      (evento.clientY - rect.top) * capa.height / rect.height
    ];
  }

  function buscarNota(posicion) {
    if (!H) return null;
    const [x, y] = transformar(posicion, H);
    const d = cancion.dist_media;
    let mejor = null;
    let mejorDistancia = 1;
    for (const nota of cancion.notas) {
      if (nota.silencio) continue;
      const dx = (x - nota.cx) / (1.45 * d);
      const dy = (y - nota.cy) / (1.15 * d);
      const distancia = dx * dx + dy * dy;
      if (distancia < mejorDistancia) {
        mejorDistancia = distancia;
        mejor = nota;
      }
    }
    return mejor;
  }

  function perderNota(ahora) {
    candidato = null;
    notaCerca = null;
    if (!fueraDesde) fueraDesde = ahora;
    if (ahora - fueraDesde > 300) ultima = null;
  }

  function seguirDedo(centro, ahora) {
    if (!centro || !H) {
      perderNota(ahora);
      return;
    }
    const nota = buscarNota(centro);
    notaCerca = nota;
    if (!nota) { perderNota(ahora); return; }
    fueraDesde = 0;
    if (nota !== candidato) { candidato = nota; desde = ahora; return; }
    const mismoAcorde = ultima && nota.acorde !== null && nota.acorde === ultima.acorde;
    if (ahora - desde > 400 && nota !== ultima && !mismoAcorde) {
      tocar(nota);
      ultima = nota;
      mensaje("Leyendo: " + nota.altura + " (" + nota.tipo + "). Para repetir, aparta el dedo y vuelve.");
    }
  }

  // Máscara HSV, morfología y contornos. Todo el tracking visual está en OpenCV.
  function detectarAzul() {
    const cv = opencv;
    ctxCaptura.drawImage(video, 0, 0, captura.width, captura.height);
    const rgba = cv.imread(captura);
    const rgb = new cv.Mat();
    const hsv = new cv.Mat();
    const mascara = new cv.Mat();
    const contornos = new cv.MatVector();
    const jerarquia = new cv.Mat();
    const minimo = new cv.Mat(captura.height, captura.width, cv.CV_8UC3, new cv.Scalar(90, 85, 55));
    const maximo = new cv.Mat(captura.height, captura.width, cv.CV_8UC3, new cv.Scalar(130, 255, 255));
    const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(5, 5));
    let mejor = null;
    try {
      cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
      cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
      cv.inRange(hsv, minimo, maximo, mascara);
      cv.morphologyEx(mascara, mascara, cv.MORPH_OPEN, kernel);
      cv.morphologyEx(mascara, mascara, cv.MORPH_CLOSE, kernel);

      if (mostrarMascara.checked) cv.imshow(mascaraCanvas, mascara);
      cv.findContours(mascara, contornos, jerarquia, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      let areaMayor = 25;
      for (let i = 0; i < contornos.size(); i++) {
        const c = contornos.get(i);
        try {
          const area = cv.contourArea(c);
          if (area > areaMayor && area < mascara.rows * mascara.cols * 0.08) {
            const momentos = cv.moments(c);
            if (momentos.m00 > 0) {
              areaMayor = area;
              mejor = [momentos.m10 / momentos.m00, momentos.m01 / momentos.m00];
            }
          }
        } finally { c.delete(); }
      }
      if (mejor) {
        mejor[0] *= video.videoWidth / captura.width;
        mejor[1] *= video.videoHeight / captura.height;
      }
      return mejor;
    } finally {
      rgba.delete(); rgb.delete(); hsv.delete(); mascara.delete();
      contornos.delete(); jerarquia.delete(); minimo.delete(); maximo.delete(); kernel.delete();
    }
  }

  function actualizar(ahora) {
    if (!flujo || !opencv || !video.videoWidth) return;
    if (ahora - ultimoFrame >= 110) {
      ultimoFrame = ahora;
      try {
        const centro = detectarAzul();
        if (centro) {
          marcador = marcador
            ? [0.5 * marcador[0] + 0.5 * centro[0], 0.5 * marcador[1] + 0.5 * centro[1]]
            : centro;
        } else {
          marcador = null;
        }
        seguirDedo(marcador, ahora);
      } catch (error) {
        if (!errorEnFrame) {
          console.error("Error en OpenCV.js:", error);
          mensaje("Error al procesar la cámara. Revisa la consola del navegador.");
          errorEnFrame = true;
        }
      }
    }
    dibujar();
  }

  function dibujar() {
    ctx.clearRect(0, 0, capa.width, capa.height);
    if (!flujo) return;
    for (let i = 0; i < puntos.length; i++) {
      const [x, y] = puntos[i];
      ctx.fillStyle = "#ffffff";
      ctx.beginPath(); ctx.arc(x, y, 10, 0, 2 * Math.PI); ctx.fill();
      ctx.fillStyle = "#1a1540";
      ctx.font = "bold 13px sans-serif";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(String(i + 1), x, y);
    }
    if (H) {
      for (const item of notasEnVideo) {
        const [x, y] = item.posicion;
        const color = colorDe(item.nota);
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.8;
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(x, y, 12, 0, Math.PI * 2); ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    if (marcador) {
      ctx.strokeStyle = "#33f19a";
      ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(marcador[0], marcador[1], 18, 0, Math.PI * 2); ctx.stroke();
      const nota = notaCerca;
      if (nota) {
        ctx.fillStyle = colorDe(nota);
        ctx.beginPath(); ctx.arc(marcador[0], marcador[1], 7, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  capa.addEventListener("pointerdown", evento => {
    if (!flujo) return;
    const p = enVideo(evento);
    if (!H) {
      if (puntos.length < 4) {
        puntos.push(p);
        if (puntos.length === 4) calibrar();
        else mensaje("Marca el punto " + (puntos.length + 1) + "/4: " + nombresEsquinas[puntos.length] + ".");
      }
    } else {
      const nota = buscarNota(p); // también permite probar tocando el vídeo
      if (nota) tocar(nota);
      else mensaje("No hay una cabeza reconocida en ese punto. Prueba otra zona.");
    }
  });

  mostrarMascara.addEventListener("change", () => {
    mascaraCanvas.hidden = !mostrarMascara.checked;
  });
  iniciarBoton.addEventListener("click", encender);
  pararBoton.addEventListener("click", detener);
  repetirBoton.addEventListener("click", reiniciarCalibracion);

  return { mostrar, ocultar, cargarCancion, actualizar, detener };
})();
