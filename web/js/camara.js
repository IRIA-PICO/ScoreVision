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
  const marco = document.querySelector("#camara-marco");
  const colorBoton = document.querySelector("#color-camara");
  const sonidoBoton = document.querySelector("#sonido-camara");

  const captura = document.createElement("canvas");
  const ctxCaptura = captura.getContext("2d", { willReadFrequently: true });
  const capturaHoja = document.createElement("canvas");
  const ctxHoja = capturaHoja.getContext("2d", { willReadFrequently: true });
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
  let rango = { min: [90, 85, 55], max: [130, 255, 255] };
  let aprendiendoColor = false;
  let manual = false;
  let ultimaBusqueda = 0;
  let ultimoEncaje = 0;

  function mensaje(texto) {
    estadoTexto.textContent = texto;
  }

  // OpenCV.js se descarga solamente al encender la cámara.
  function cargarOpenCV() {
    if (promesaOpenCV) return promesaOpenCV;
    promesaOpenCV = new Promise((resolve, reject) => {
      const limite = setTimeout(() => reject(new Error("OpenCV.js tarda demasiado en cargar.")), 60000);
      const listo = (modulo) => {
        clearTimeout(limite);
        if (!(modulo instanceof Promise)) delete modulo.then;
        resolve(modulo);
      };
      const script = document.createElement("script");
      script.src = "https://docs.opencv.org/4.x/opencv.js";
      script.async = true;
      script.onerror = () => {
        clearTimeout(limite);
        script.remove();
        reject(new Error("No se pudo descargar OpenCV.js. Comprueba la conexión."));
      };
      script.onload = () => {
        const modulo = window.cv;
        if (!modulo) reject(new Error("OpenCV.js no ha creado el objeto cv."));
        else if (modulo instanceof Promise) modulo.then(listo, reject);
        else if (modulo.Mat) listo(modulo);
        else if (typeof modulo.then === "function") modulo.then(listo);
        else modulo.onRuntimeInitialized = () => listo(modulo);
      };
      document.head.appendChild(script);
    }).catch(error => {
      // Si la descarga falla, permitimos volver a intentarla.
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
    if (!flujo) mensaje("Pulsa Encender cámara y enseña la partitura entera.");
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

      ajustarVideo();
      pararBoton.hidden = false;
      iniciarBoton.hidden = true;
      reiniciarCalibracion();

      mensaje("Cámara abierta. Cargando OpenCV.js...");
      opencv = await cargarOpenCV();
      if (abierto) {
        colorBoton.hidden = false;
        sonidoBoton.hidden = false;
        reiniciarCalibracion();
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

  function ajustarVideo() {
    if (!video.videoWidth) return;
    if (capa.width === video.videoWidth && capa.height === video.videoHeight) return;
    capa.width = video.videoWidth;
    capa.height = video.videoHeight;
    captura.width = Math.min(480, video.videoWidth);
    captura.height = Math.round(captura.width * video.videoHeight / video.videoWidth);
    marco.style.setProperty("--ratio", video.videoWidth / video.videoHeight);
    if (flujo) reiniciarCalibracion();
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
    colorBoton.hidden = true;
    sonidoBoton.hidden = true;
    aprendiendoColor = false;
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
    ultimoEncaje = 0;
    repetirBoton.hidden = !(opencv && flujo);
    repetirBoton.textContent = manual ? "Volver a automático" : "Marcar 4 puntos a mano";
    if (opencv) pedirPasoActual();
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

  function ordenarEsquinas(lista) {
    const porAltura = [...lista].sort((a, b) => a[1] - b[1]);
    const [arribaIzq, arribaDer] = porAltura.slice(0, 2).sort((a, b) => a[0] - b[0]);
    const [abajoIzq, abajoDer] = porAltura.slice(2).sort((a, b) => a[0] - b[0]);
    return [arribaIzq, arribaDer, abajoDer, abajoIzq];
  }

  function guardarHomografia(directa, inversa) {
    liberarH();
    H = directa;        // vídeo -> partitura
    Hinv = inversa;     // partitura -> vídeo
    notasEnVideo = cancion.notas.filter(n => !n.silencio).map(n => ({
      nota: n, posicion: transformar([n.cx, n.cy], Hinv)
    }));
  }

  // Cada pentagrama queda como una franja: umbral, apertura horizontal y cierre vertical.
  function buscarPentagramas() {
    const cv = opencv;
    capturaHoja.width = Math.min(960, video.videoWidth);
    capturaHoja.height = Math.round(capturaHoja.width * video.videoHeight / video.videoWidth);
    ctxHoja.drawImage(video, 0, 0, capturaHoja.width, capturaHoja.height);
    const lado = Math.max(capturaHoja.width, capturaHoja.height);
    const rgba = cv.imread(capturaHoja);
    const gris = new cv.Mat();
    const binaria = new cv.Mat();
    const contornos = new cv.MatVector();
    const jerarquia = new cv.Mat();
    const nucleo = (ancho, alto) => cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(ancho, alto));
    const engordar = nucleo(1, 3);
    const horizontal = nucleo(Math.round(lado / 45), 1);
    const unir = nucleo(Math.round(lado / 60), Math.round(lado / 55));
    const proporcion = 4 * cancion.dist_media / (cancion.marco[1][0] - cancion.marco[0][0]);
    try {
      cv.cvtColor(rgba, gris, cv.COLOR_RGBA2GRAY);
      cv.adaptiveThreshold(gris, binaria, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, 31, 12);
      cv.dilate(binaria, binaria, engordar);
      cv.morphologyEx(binaria, binaria, cv.MORPH_OPEN, horizontal);
      cv.morphologyEx(binaria, binaria, cv.MORPH_CLOSE, unir);
      cv.findContours(binaria, contornos, jerarquia, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_NONE);

      const franjas = [];
      for (let i = 0; i < contornos.size(); i++) {
        const c = contornos.get(i);
        try {
          const caja = cv.boundingRect(c);
          if (caja.width < capturaHoja.width * 0.3 || caja.height > caja.width * 0.35) continue;
          const datos = c.data32S;
          // Las esquinas salen de las columnas de los extremos, donde no llegan las barras de las notas.
          const margen = Math.max(3, caja.width * 0.012);
          const lateral = (cercaDe) => {
            let arriba = null;
            let abajo = null;
            for (let j = 0; j < datos.length; j += 2) {
              if (Math.abs(datos[j] - cercaDe) > margen) continue;
              const y = datos[j + 1];
              if (arriba === null || y < arriba) arriba = y;
              if (abajo === null || y > abajo) abajo = y;
            }
            return [arriba, abajo];
          };
          const x0 = caja.x;
          const x1 = caja.x + caja.width - 1;
          const [arribaIzq, abajoIzq] = lateral(x0);
          const [arribaDer, abajoDer] = lateral(x1);
          const alto = (abajoIzq - arribaIzq + abajoDer - arribaDer) / 2;
          // Una raya suelta (el borde del papel) es demasiado fina para ser un pentagrama.
          if (alto < caja.width * proporcion * 0.5 || alto > caja.width * proporcion * 1.8) continue;
          franjas.push({
            esquinas: [[x0, arribaIzq], [x1, arribaDer], [x1, abajoDer], [x0, abajoIzq]],
            ancho: Math.hypot(x1 - x0, arribaDer - arribaIzq),
            y: (arribaIzq + arribaDer + abajoDer + abajoIzq) / 4
          });
        } finally { c.delete(); }
      }
      const mayor = Math.max(0, ...franjas.map(f => f.ancho));
      const escala = video.videoWidth / capturaHoja.width;
      return franjas
        .filter(f => f.ancho > mayor * 0.75)
        .sort((a, b) => a.y - b.y)
        .map(f => f.esquinas.map(([x, y]) => [x * escala, y * escala]));
    } finally {
      rgba.delete(); gris.delete(); binaria.delete(); contornos.delete(); jerarquia.delete();
      engordar.delete(); horizontal.delete(); unir.delete();
    }
  }

  // Empareja las franjas con los pentagramas de la canción y solo acepta el encaje si cuadra.
  function calibrarSolo(ahora) {
    const cv = opencv;
    const franjas = buscarPentagramas();
    if (franjas.length !== cancion.pentagramas.length) return false;
    const izquierda = (cancion.marco[0][0] + cancion.marco[3][0]) / 2;
    const derecha = (cancion.marco[1][0] + cancion.marco[2][0]) / 2;
    const enHoja = cancion.pentagramas.map(lineas => [
      [izquierda, lineas[0]], [derecha, lineas[0]], [derecha, lineas[4]], [izquierda, lineas[4]]
    ]).flat();
    const enCamara = franjas.flat();
    const origen = cv.matFromArray(enCamara.length, 1, cv.CV_32FC2, enCamara.flat());
    const destino = cv.matFromArray(enHoja.length, 1, cv.CV_32FC2, enHoja.flat());
    let directa = null;
    let inversa = null;
    try {
      directa = cv.findHomography(origen, destino);
      inversa = cv.findHomography(destino, origen);
      if (directa.empty() || inversa.empty()) return false;
      const error = Math.max(...enCamara.map((p, i) => {
        const [x, y] = transformar(p, directa);
        return Math.hypot(x - enHoja[i][0], y - enHoja[i][1]);
      }));
      if (!(error < cancion.dist_media * 0.9)) return false;
      const primera = !H;
      guardarHomografia(directa, inversa);
      directa = inversa = null;
      ultimoEncaje = ahora;
      if (primera && !aprendiendoColor) pedirPasoActual();
      return true;
    } finally {
      origen.delete();
      destino.delete();
      if (directa) directa.delete();
      if (inversa) inversa.delete();
    }
  }

  function calibrar() {
    if (!opencv) { mensaje("OpenCV todavía se está cargando."); return; }
    const cv = opencv;
    puntos = ordenarEsquinas(puntos);
    const origen = cv.matFromArray(4, 1, cv.CV_32FC2, puntos.flat());
    const destino = cv.matFromArray(4, 1, cv.CV_32FC2, cancion.marco.flat());
    try {
      guardarHomografia(
        cv.getPerspectiveTransform(origen, destino),
        cv.getPerspectiveTransform(destino, origen)
      );
      pedirPasoActual();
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
    if (ahora - desde > 220 && nota !== ultima && !mismoAcorde) {
      tocar(nota);
      ultima = nota;
      mensaje("Leyendo: " + nota.altura + " (" + nota.tipo + "). Para repetir, aparta el dedo y vuelve.");
    }
  }

  function pedirPasoActual() {
    if (H) mensaje("¡Partitura encontrada! Señala una nota con la punta azul.");
    else if (manual) mensaje("Marca el punto " + (puntos.length + 1) + "/4: " + nombresEsquinas[puntos.length] + ".");
    else mensaje("Buscando la partitura… Enséñala entera, derecha y sin la mano encima.");
  }

  function aprenderColor(p) {
    const cv = opencv;
    const lado = 7;
    const limitar = (v, max) => Math.max(0, Math.min(max, v));
    const x = limitar(Math.round(p[0] * captura.width / video.videoWidth) - 3, captura.width - lado);
    const y = limitar(Math.round(p[1] * captura.height / video.videoHeight) - 3, captura.height - lado);
    ctxCaptura.drawImage(video, 0, 0, captura.width, captura.height);
    const rgba = cv.imread(captura);
    const zona = rgba.roi(new cv.Rect(x, y, lado, lado));
    const rgb = new cv.Mat();
    const hsv = new cv.Mat();
    try {
      cv.cvtColor(zona, rgb, cv.COLOR_RGBA2RGB);
      cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
      const [h, s, v] = cv.mean(hsv);
      if (h < 80 || h > 145 || s < 60 || v < 40) {
        mensaje("Ahí no veo un azul claro. Toca en el centro de la pegatina.");
        return;
      }
      rango = {
        min: [h - 12, Math.max(60, s - 70), Math.max(40, v - 80)],
        max: [h + 12, 255, 255]
      };
      aprendiendoColor = false;
      pedirPasoActual();
    } finally {
      zona.delete(); rgba.delete(); rgb.delete(); hsv.delete();
    }
  }

  function dentroDePartitura(posicion) {
    if (!H) return true;
    const [x, y] = transformar(posicion, H);
    const margen = 3 * cancion.dist_media;
    return x >= -margen && x <= cancion.ancho + margen && y >= -margen && y <= cancion.alto + margen;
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
    const minimo = new cv.Mat(captura.height, captura.width, cv.CV_8UC3, new cv.Scalar(...rango.min));
    const maximo = new cv.Mat(captura.height, captura.width, cv.CV_8UC3, new cv.Scalar(...rango.max));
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
            const caja = cv.boundingRect(c);
            const punta = [
              (caja.x + caja.width / 2) * video.videoWidth / captura.width,
              caja.y * video.videoHeight / captura.height
            ];
            if (dentroDePartitura(punta)) {
              areaMayor = area;
              mejor = punta;
            }
          }
        } finally { c.delete(); }
      }
      return mejor;
    } finally {
      rgba.delete(); rgb.delete(); hsv.delete(); mascara.delete();
      contornos.delete(); jerarquia.delete(); minimo.delete(); maximo.delete(); kernel.delete();
    }
  }

  function actualizar(ahora) {
    if (!flujo || !opencv || !video.videoWidth) return;
    // Se vuelve a buscar la hoja cada poco: así se puede mover el móvil.
    if (!manual && ahora - ultimaBusqueda >= 450) {
      ultimaBusqueda = ahora;
      try {
        calibrarSolo(ahora);
      } catch (error) {
        console.error("Error al buscar la partitura:", error);
      }
    }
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
        if (!aprendiendoColor) seguirDedo(marcador, ahora);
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
    const k = capa.clientWidth ? capa.width / capa.clientWidth : 1;
    for (let i = 0; i < puntos.length; i++) {
      const [x, y] = puntos[i];
      ctx.fillStyle = "#ffffff";
      ctx.beginPath(); ctx.arc(x, y, 11 * k, 0, 2 * Math.PI); ctx.fill();
      ctx.fillStyle = "#1a1540";
      ctx.font = `bold ${13 * k}px sans-serif`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(String(i + 1), x, y);
    }
    if (H) {
      for (const item of notasEnVideo) {
        const [x, y] = item.posicion;
        ctx.strokeStyle = colorDe(item.nota);
        ctx.globalAlpha = 0.8;
        ctx.lineWidth = 2 * k;
        ctx.beginPath(); ctx.arc(x, y, 7 * k, 0, Math.PI * 2); ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    if (marcador) {
      ctx.strokeStyle = "#33f19a";
      ctx.lineWidth = 3 * k;
      ctx.beginPath(); ctx.arc(marcador[0], marcador[1], 13 * k, 0, Math.PI * 2); ctx.stroke();
      if (notaCerca) {
        ctx.fillStyle = colorDe(notaCerca);
        ctx.beginPath(); ctx.arc(marcador[0], marcador[1], 5 * k, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  capa.addEventListener("pointerdown", evento => {
    if (!flujo) return;
    const p = enVideo(evento);
    if (aprendiendoColor) {
      aprenderColor(p);
    } else if (!H) {
      if (manual && puntos.length < 4) {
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
  repetirBoton.addEventListener("click", () => {
    manual = !manual;
    reiniciarCalibracion();
  });
  sonidoBoton.addEventListener("click", () => {
    Sinte.iniciar();
    Sinte.tocar(72, null, 0.9);
    mensaje("Sonido de prueba (audio: " + Sinte.estado + "). Si no lo oyes, quita el modo silencio y sube el volumen.");
  });
  colorBoton.addEventListener("click", () => {
    aprendiendoColor = true;
    candidato = notaCerca = null;
    mensaje("Pon la pegatina a la vista y tócala en el vídeo.");
  });
  video.addEventListener("resize", ajustarVideo);

  return { mostrar, ocultar, cargarCancion, actualizar, detener };
})();
