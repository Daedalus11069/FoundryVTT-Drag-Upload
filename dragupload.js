Hooks.once("init", async () => {
  const usingTheForge =
    typeof ForgeVTT != "undefined" && ForgeVTT.usingTheForge;

  game.settings.register("dragupload", "fileUploadSource", {
    name: "The path files should be uploaded to",
    scope: "world",
    config: !usingTheForge,
    type: String,
    default: usingTheForge ? "forgevtt" : "data",
    choices: {
      data: game.i18n.localize("FILES.SourceUser"),
      s3: game.i18n.localize("FILES.SourceS3")
    },
    onChange: async () => {
      await initializeDragUpload();
    }
  });

  game.settings.register("dragupload", "fileUploadFolder", {
    name: "The path files should be uploaded to",
    hint: "Should look like 'dragupload/uploaded'",
    scope: "world",
    config: true,
    type: String,
    default: "dragupload/uploaded",
    onChange: async () => {
      await initializeDragUpload();
    }
  });

  try {
    const buckets =
      await foundry.applications.apps.FilePicker.implementation.browse(
        "s3",
        ""
      );
    let bucketChoices = {};
    for (let bucket of buckets.dirs) {
      bucketChoices[bucket] = bucket;
    }
    game.settings.register("dragupload", "fileUploadBucket", {
      name: "If using S3, what S3 bucket should be used",
      scope: "world",
      config: !usingTheForge,
      type: String,
      default: usingTheForge
        ? ""
        : foundry.applications.apps.FilePicker.implementation.S3_BUCKETS
            ?.length > 0
        ? foundry.applications.apps.FilePicker.implementation.S3_BUCKETS[0]
        : "",
      choices: bucketChoices,
      onChange: async () => {
        await initializeDragUpload();
      }
    });
  } catch {}
});

Hooks.once("ready", async function () {
  // Setup variables and folders
  await initializeDragUpload();

  // Enable binding
  new foundry.applications.ux.DragDrop.implementation({
    callbacks: {
      drop: handleDrop
    }
  }).bind(document.getElementById("board"));
});

async function initializeDragUpload() {
  if (
    game.user.isGM ||
    game.user.hasPermission(CONST.USER_PERMISSIONS.FILES_UPLOAD)
  ) {
    await createFoldersIfMissing();
  }

  //const targetBucket = game.settings.get("dragupload", "fileUploadBucket");
  let folderParts = [];
  const targetFolder = game.settings.get("dragupload", "fileUploadFolder");
  folderParts = folderParts
    .concat(targetFolder.split("/"))
    .filter(x => x !== "");

  window.dragUpload = {};
  window.dragUpload.targetFolder = folderParts.join("/");
}

async function createFoldersIfMissing() {
  const targetLocation = game.settings.get("dragupload", "fileUploadFolder");
  const targetLocationFolders = targetLocation.split("/").filter(x => x !== "");
  let pathParts = [];
  for (const folder of targetLocationFolders) {
    pathParts.push(folder);
    await createFolderIfMissing(pathParts.join("/"));
  }
  await createFolderIfMissing(pathParts.concat("tokens").join("/"));
  await createFolderIfMissing(pathParts.concat("tiles").join("/"));
  await createFolderIfMissing(pathParts.concat("ambient").join("/"));
  await createFolderIfMissing(pathParts.concat("journals").join("/"));
  await createFolderIfMissing(pathParts.concat("playlists").join("/"));
}

async function createFolderIfMissing(folderPath) {
  const source = game.settings.get("dragupload", "fileUploadSource");
  try {
    let result =
      await foundry.applications.apps.FilePicker.implementation.browse(
        source,
        folderPath
      );
    if (!result.dir.includes(folderPath))
      await foundry.applications.apps.FilePicker.implementation.createDirectory(
        source,
        folderPath,
        source === "s3"
          ? { bucket: game.settings.get("dragupload", "fileUploadBucket") }
          : {}
      );
  } catch (error) {
    try {
      await foundry.applications.apps.FilePicker.implementation.createDirectory(
        source,
        folderPath,
        source === "s3"
          ? { bucket: game.settings.get("dragupload", "fileUploadBucket") }
          : {}
      );
    } catch {}
  }
}

/**
 * Safely delegate a drop event to Foundry's canvas handler when available.
 * If the internal API is missing (or the scene/canvas isn't ready) call a
 * public Hook fallback so other modules can respond instead of throwing.
 */
function safeCanvasDrop(event) {
  try {
    if (
      typeof canvas !== "undefined" &&
      canvas &&
      typeof canvas._onDrop === "function"
    ) {
      return canvas._onDrop(event);
    }
  } catch (err) {
    // swallow errors from calling private APIs
    console.warn("DragUpload | canvas._onDrop threw:", err);
  }

  event.preventDefault();
  const data =
    foundry.applications.ux.TextEditor.implementation.getDragEventData(event);

  // Acquire the cursor position transformed to Canvas coordinates
  const { x, y } = canvas.canvasCoordinatesFromClient({
    x: event.clientX,
    y: event.clientY
  });
  data.x = x;
  data.y = y;

  const allowed = Hooks.call("dropCanvasData", canvas, data, event);
  if (allowed === false) return;

  // Handle different data types
  switch (data.type) {
    case "Actor":
      return canvas.tokens._onDropActorData(event, data);
    case "JournalEntry":
    case "JournalEntryPage":
      return canvas.notes._onDropData(event, data);
    case "Macro":
      return game.user.assignHotbarMacro(null, Number(data.slot));
    case "PlaylistSound":
      return canvas.sounds._onDropData(event, data);
    case "Tile":
      return canvas.tiles._onDropData(event, data);
  }
}

function isAudioFile(file) {
  const name = (file.name || "").toLowerCase();
  const ext = name.includes(".") ? name.substring(name.lastIndexOf(".") + 1) : "";
  if (ext === "webm") return !!file.type && file.type.startsWith("audio/");
  return Object.keys(CONST.AUDIO_FILE_EXTENSIONS).includes(ext);
}

// Attach drop handling to the playlist sidebar tab so audio files can be
// dropped onto a playlist (or an empty area to create a new playlist).
Hooks.on("renderPlaylistDirectory", (app, html) => {
  const root = html instanceof HTMLElement ? html : html?.[0] ?? app.element;
  if (!root || root.dataset.dragUploadPlaylist) return;
  root.dataset.dragUploadPlaylist = "true";

  root.addEventListener(
    "dragover",
    event => {
      if (event.dataTransfer?.types?.includes("Files")) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }
    },
    true
  );
  root.addEventListener("drop", handlePlaylistDrop, true);
});

async function handlePlaylistDrop(event) {
  const dropped = Array.from(event.dataTransfer?.files ?? []);
  const files = dropped.filter(isAudioFile);

  // Not an upload of audio files: let Foundry's own playlist drag/drop run
  if (files.length === 0) return;

  event.preventDefault();
  event.stopPropagation();
  console.debug("DragUpload | Got playlist drop:", files);

  if (
    !game.user.isGM &&
    !game.user.hasPermission(CONST.USER_PERMISSIONS.FILES_UPLOAD)
  ) {
    return ui.notifications.warn("You do not have permission to upload files!");
  }

  let playlist = null;
  const el = event.target.closest?.(".playlist[data-entry-id], .playlist[data-playlist-id]");
  if (el) {
    playlist = game.playlists.get(el.dataset.entryId ?? el.dataset.playlistId);
  }

  if (playlist) {
    if (!playlist.canUserModify(game.user, "update")) {
      return ui.notifications.warn(
        "You do not have permission to modify this playlist!"
      );
    }
  } else {
    if (!game.user.can("PLAYLIST_CREATE")) {
      return ui.notifications.warn(
        "You do not have permission to create playlists!"
      );
    }
    const base = files[0].name.replace(/\.[^.]+$/, "");
    playlist = await Playlist.create({
      name: files.length === 1 ? base : "Uploaded Audio"
    });
  }

  const source = game.settings.get("dragupload", "fileUploadSource");
  const sounds = [];
  for (const file of files) {
    try {
      const response =
        await foundry.applications.apps.FilePicker.implementation.upload(
          source,
          window.dragUpload.targetFolder + "/playlists",
          file,
          source === "s3"
            ? { bucket: game.settings.get("dragupload", "fileUploadBucket") }
            : {}
        );
      if (!response?.path) continue;
      sounds.push({
        name: file.name.replace(/\.[^.]+$/, ""),
        path: response.path
      });
    } catch (err) {
      console.error("DragUpload | Failed to upload", file.name, err);
      ui.notifications.error(`Failed to upload ${file.name}`);
    }
  }

  if (sounds.length > 0) {
    await playlist.createEmbeddedDocuments("PlaylistSound", sounds);
    ui.notifications.info(
      `Added ${sounds.length} track(s) to playlist "${playlist.name}"`
    );
  }
}

async function handleDrop(event) {
  event.preventDefault();
  console.debug("Got handleDrop event:");
  console.debug(event);

  const files = event.dataTransfer.files;
  console.debug("FileList is: ");
  console.debug(files);

  let file;
  if (!files || files.length === 0) {
    let url = event.dataTransfer.getData("Text");
    if (!url) {
      console.log("DragUpload | No Files detected, exiting");
      // Let Foundry handle the event instead (safe)
      return safeCanvasDrop(event);
    }
    // trimming query string
    if (url.includes("?")) url = url.substr(0, url.indexOf("?"));
    const splitUrl = url.split("/");
    let filename = splitUrl[splitUrl.length - 1];
    if (!filename.includes(".")) {
      console.log("DragUpload | Dragged non-file text:", url);
      // Let Foundry handle the event instead (safe)
      return safeCanvasDrop(event);
    }
    const extension = filename.substr(filename.lastIndexOf(".") + 1);
    const validExtensions = Object.keys(CONST.IMAGE_FILE_EXTENSIONS)
      .concat(Object.keys(CONST.VIDEO_FILE_EXTENSIONS))
      .concat(Object.keys(CONST.AUDIO_FILE_EXTENSIONS));
    if (!validExtensions.includes(extension)) {
      console.log("DragUpload | Dragged file with bad extension:", url);
      // Let Foundry handle the event instead (safe)
      return safeCanvasDrop(event);
    }
    // special case: chrome imgur drag from an album gives a low-res webp file instead of a PNG
    if (url.includes("imgur") && filename.endsWith("_d.webp")) {
      filename =
        filename.substr(0, filename.length - "_d.webp".length) + ".png";
      url = url.substr(0, url.length - "_d.webp".length) + ".png";
    }
    // must be a valid file URL!
    file = { isExternalUrl: true, url: url, name: filename };
  } else {
    file = files[0];
  }

  // file.path won't be set if it's an image dragged from within foundry itself instead of dragged from the OS
  if (file == undefined) {
    console.log("Drag Upload | No Files detected");

    // Let Foundry handle the event instead (safe)
    return safeCanvasDrop(event);
  }
  console.debug("file is: ");
  console.debug(file);

  if (
    Object.keys(CONST.AUDIO_FILE_EXTENSIONS).filter(
      x => x != "webm" && file.name.endsWith(x)
    ).length > 0
  ) {
    await HandleAudioFile(event, file);
    return;
  }

  const layer = game.canvas.activeLayer.name;

  if (layer.includes("BackgroundLayer")) {
    await CreateTile(event, file, false);
  } else if (layer.includes("ForegroundLayer")) {
    await CreateTile(event, file, true);
  } else if (layer.includes("TokenLayer")) {
    await CreateActor(event, file);
  } else if (layer.includes("NotesLayer")) {
    await CreateJournalPin(event, file);
  } else {
    await CreateTile(event, file);
  }
}

async function HandleAudioFile(event, file) {
  console.debug(file.name + " is an audio file");

  await CreateAmbientAudio(event, file);
}

async function CreateAmbientAudio(event, file) {
  const source = game.settings.get("dragupload", "fileUploadSource");
  let response;
  if (file.isExternalUrl) {
    response = { path: file.url };
  } else {
    response = await foundry.applications.apps.FilePicker.implementation.upload(
      source,
      window.dragUpload.targetFolder + "/ambient",
      file,
      source === "s3"
        ? { bucket: game.settings.get("dragupload", "fileUploadBucket") }
        : {}
    );
  }

  const data = {
    t: "l",
    path: response.path,
    radius: 10,
    easing: true,
    repeat: true,
    volume: 1.0
  };

  convertXYtoCanvas(data, event);

  canvas.sounds.activate();
  await canvas.scene.createEmbeddedDocuments("AmbientSound", [data]);
}

async function CreateTile(event, file, overhead) {
  const source = game.settings.get("dragupload", "fileUploadSource");
  let response;
  if (file.isExternalUrl) {
    response = { path: file.url };
  } else {
    response = await foundry.applications.apps.FilePicker.implementation.upload(
      source,
      window.dragUpload.targetFolder + "/tiles",
      file,
      source === "s3"
        ? { bucket: game.settings.get("dragupload", "fileUploadBucket") }
        : {}
    );
  }

  const data = CreateImgData(event, response);

  const tex = await (foundry.canvas?.loadTexture ?? loadTexture)(data.img);
  const ratio =
    canvas.dimensions.size / (data.tileSize || canvas.dimensions.size);
  data.texture = {
    src: data.img
  };
  const texSource = tex.source ?? tex.baseTexture ?? tex;
  data.width = (texSource.width ?? tex.width) * ratio;
  data.height = (texSource.height ?? tex.height) * ratio;
  data.overhead = overhead;

  // Optionally snap to grid
  data.x = data.x - data.width / 2;
  data.y = data.y - data.height / 2;
  if (!event.shiftKey) foundry.utils.mergeObject(data, snapPoint(data.x, data.y));

  // Create the tile as hidden if the ALT key is pressed
  if (event.altKey) data.hidden = true;

  // Activate Tile layer (if not already active)
  if (game.release?.generation <= 9) {
    if (overhead) {
      canvas.foreground.activate();
    } else {
      canvas.background.activate();
    }
  } else {
    try {
      const controls = ui.controls.controls;
      const tiles = Array.isArray(controls)
        ? controls.find(c => c.name === "tiles")
        : controls?.tiles;
      if (tiles) tiles.foreground = !!overhead;
      if (canvas.tiles) canvas.tiles.foreground = !!overhead;
    } catch (err) {
      console.warn("DragUpload | Could not set tile layer mode:", err);
    }
    canvas.perception.update({ refreshLighting: true, refreshTiles: true });
  }
  return canvas.scene.createEmbeddedDocuments("Tile", [data], {});
}

async function CreateJournalPin(event, file) {
  const source = game.settings.get("dragupload", "fileUploadSource");
  let response;
  if (file.isExternalUrl) {
    response = { path: file.url };
  } else {
    response = await foundry.applications.apps.FilePicker.implementation.upload(
      source,
      window.dragUpload.targetFolder + "/journals",
      file,
      source === "s3"
        ? { bucket: game.settings.get("dragupload", "fileUploadBucket") }
        : {}
    );
  }
  console.debug("Got response: ");
  console.debug(response);

  const data = {
    name: file.name,
    img: response.path
  };

  const journal = await JournalEntry.create(data);
  console.debug("Created journal entry: ");
  console.debug(journal);

  const pinData = {
    entryId: journal.id,
    icon: "icons/svg/book.svg",
    iconSize: 40,
    text: "",
    fontSize: 48,
    textAnchor: CONST.TEXT_ANCHOR_POINTS.CENTER
  };

  convertXYtoCanvas(pinData, event);

  // Activate Notes layer (if not already active)
  canvas.notes.activate();
  return canvas.scene.createEmbeddedDocuments("Note", [pinData], {});
}

async function CreateActor(event, file) {
  const source = game.settings.get("dragupload", "fileUploadSource");
  let response;
  if (file.isExternalUrl) {
    response = { path: file.url };
  } else {
    response = await foundry.applications.apps.FilePicker.implementation.upload(
      source,
      window.dragUpload.targetFolder + "/tokens",
      file,
      source === "s3"
        ? { bucket: game.settings.get("dragupload", "fileUploadBucket") }
        : {}
    );
  }
  console.debug("Got response: ");
  console.debug(response);

  const data = CreateImgData(event, response);
  data.name = file.name;
  const tokenData = CreateImgData(event, response);

  if (
    Object.keys(CONST.IMAGE_FILE_EXTENSIONS).filter(x => file.name.endsWith(x))
      .length == 0
  ) {
    data.img = "";
  }

  // Ensure the user has permission to drop the actor and create a Token
  if (!game.user.can("TOKEN_CREATE")) {
    return ui.notifications.warn(
      `You do not have permission to create new Tokens!`
    );
  }

  const types = Object.keys(CONFIG.Actor.sheetClasses);
  types.push("actorless");

  if (types.length > 1) {
    const DialogV2 = foundry.applications.api.DialogV2;
    await DialogV2.wait({
      window: { title: "What Type should this Actor be created as?" },
      classes: ["drag-upload-dialog"],
      buttons: types.map((x, i) => ({
        action: x,
        label: x,
        default: i === 0,
        callback: async () =>
          await CreateActorWithType(event, data, tokenData, x)
      })),
      rejectClose: false
    });
  } else {
    await CreateActorWithType(event, data, tokenData, types[0]);
  }
}

async function CreateActorWithType(event, data, tokenImageData, type) {
  let createdType = type;
  if (type === "actorless") {
    createdType = Object.keys(CONFIG.Actor.sheetClasses)[0];
  }

  let actorName = data.name;
  if (actorName.includes(".")) {
    actorName = actorName.split(".")[0];
  }

  const actor = await getDocumentClass("Actor").create({
    name: actorName,
    type: createdType,
    img: data.img
  });

  let prototypeToken;
  let actorId;
  if (game.release?.generation <= 9) {
    prototypeToken = actor.data.token;
    actorId = actor.data._id;
  } else {
    prototypeToken = actor.prototypeToken;
    actorId = actor._id;
  }

  // Prepare Token data specific to this placement
  const hg = canvas.dimensions.size / 2;
  data.x -= prototypeToken.width * hg;
  data.y -= prototypeToken.height * hg;

  let tokenData = {
    x: data.x,
    y: data.y,
    hidden: event.altKey,
    texture: { src: tokenImageData.img }
  };

  // Snap the dropped position and validate that it is in-bounds
  if (!event.shiftKey)
    foundry.utils.mergeObject(tokenData, snapPoint(data.x, data.y));
  if (
    game.release?.generation <= 9 &&
    !canvas.grid.hitArea.contains(tokenData.x, tokenData.y)
  )
    return false;
  if (game.release?.generation > 9) {
    const d = canvas.dimensions;
    tokenData.x = Math.clamp(tokenData.x, 0, d.width - 1);
    tokenData.y = Math.clamp(tokenData.y, 0, d.height - 1);
  }

  // Get the Token image
  if (prototypeToken.randomImg) {
    let images = await actor.getTokenImages();
    images = images.filter(
      i => images.length === 1 || !(i === this._lastWildcard)
    );
    const image = images[Math.floor(Math.random() * images.length)];
    tokenData.texture = { src: image };
  }

  // Merge Token data with the default for the Actor
  tokenData = foundry.utils.mergeObject(
    prototypeToken.toObject?.() ?? foundry.utils.duplicate(prototypeToken),
    tokenData,
    { inplace: true }
  );
  tokenData.actorId = actorId;
  tokenData.actorLink = true;

  // Submit the Token creation request and activate the Tokens layer (if not already active)
  canvas.getLayerByEmbeddedName("Token").activate();
  await canvas.scene.createEmbeddedDocuments("Token", [tokenData], {});

  // delete actor if it's actorless
  if (type === "actorless") {
    actor.delete();
  }
}

function snapPoint(x, y) {
  if (typeof canvas.grid.getSnappedPoint === "function") {
    return canvas.grid.getSnappedPoint(
      { x, y },
      { mode: CONST.GRID_SNAPPING_MODES.CENTER }
    );
  }
  return canvas.grid.getSnappedPosition(x, y, 1);
}

function CreateImgData(event, response) {
  const data = {
    img: response.path
  };

  convertXYtoCanvas(data, event);

  return data;
}

function convertXYtoCanvas(data, event) {
  // Acquire the cursor position transformed to Canvas coordinates
  const [x, y] = [event.clientX, event.clientY];
  const t = canvas.stage.worldTransform;
  data.x = (x - t.tx) / canvas.stage.scale.x;
  data.y = (y - t.ty) / canvas.stage.scale.y;

  // Allow other modules to overwrite this, such as Isometric
  Hooks.callAll("dragDropPositioning", { event: event, data: data });
  console.debug("Converted x/y values to canvas: ");
  console.debug(data);
}
