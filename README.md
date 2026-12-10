# Dressing Room

Layered character appearances for Foundry VTT (v14): a base figure with changeable hair, clothing and accessories.

A character's look is a base picture plus the pieces it wears, each an image layer. Dressing Room draws the look into
two ordinary picture files and sets them on the actor:

- the **portrait** (`actor.img`): the whole figure. This is what the character sheet shows, and what any module that
  displays character art reads (pop-up art, portraits in chat, theatre-style inserts), with no knowledge of layers;
- the **token image**: a framed part of the figure (head and shoulders by default) or the whole figure.

It works with any game system and makes no assumption about the shape of the base: a layer either lines up by itself
or is placed by hand once.

## Installing

In Foundry's setup screen: **Add-on Modules → Install Module**, paste this into *Manifest URL* and install:

```
https://github.com/jahonius/dressing-room/releases/latest/download/module.json
```

Then, in the world: **Game Settings → Manage Modules**, tick *Dressing Room*. Later versions arrive through the
*Update* button on the same setup screen.

The pictures (bases, pieces, and what is drawn for each character) are kept in the world's own folder on the server, so
art is added through the module's windows on the server it will be used on.

## How layers line up

**Draw the layer on the base's canvas.** A layer image with the same proportions as the base picture is drawn straight
over it, edge to edge, at whatever resolution. This is the intended way to supply layers: export each one from your
drawing program at the base's canvas size with a transparent background, and nothing needs placing.

**Or place it by hand.** Any other image (a piece cut from a sheet, a hat from somewhere else) is placed once per base
in the fitting window: drag to move, drag a corner or use the wheel to size, turn, mirror, stretch. The placement is
stored as fractions of the base canvas, so it holds if the files are later replaced at another resolution.

To fit one part of a piece to the figure (a collar to the neck, a waistline to the waist), **pin** it: *Pin a spot*,
then click that spot of the piece. Move the piece until the spot sits where it belongs; from then on sizing, turning
and mirroring happen around the pin, so the spot stays put while the rest of the piece is fitted. Drag the pin to hold
another spot, or remove it to size the piece about its middle again.

## Getting started (GM)

Open the library from the **Dressing Room** button at the top of the Actors sidebar (or Game Settings → Dressing Room).

1. **Add a base figure.** Choose the picture, among the server's files or *From this computer*. If it has a flat
   background (a scan on paper, a grey backdrop) the import window removes it: adjust *Tolerance* until the figure is
   clean, and use *Clear a leftover patch* on anything left behind. Pockets of background enclosed by the figure
   (between an arm and the hip) are cleared too.

   A figure cut out of a white background often keeps a thin light band round it, which shows as an outline on any
   backdrop but white. **Clean the edge** (the broom on the base's card) takes it out: it shows the figure on a blue
   backdrop, where a halo is plain, and the band goes as *Width* is set. Each pixel near the edge is taken as the
   figure's colour mixed with the background's, and the background's part is taken out, so dark line work stays and
   the light band fades. Click the picture to look closer, and hold *Hold to see it as it was* to compare. *Pull in*
   and *Soften* work on the outline after that. Saving gives the base a new picture and keeps the one it had:
   *Back to the original picture* is always there, and cleaning again starts from the original. The picture keeps its
   size, so pieces stay where they were placed; every character on the base is drawn again, and the template an
   image generator is given shows the cleaned figure.
2. **Add pieces**, per slot:
   - *Add file* / *Add folder*: layer files used where they are. A folder's images go to the slot you clicked; images
     in a sub-folder named after a slot (`hair/`, `clothing/`) go to that slot. A file ending in `-behind` becomes the
     behind-the-body half of the piece with the rest of its name (`cloak.webp` + `cloak-behind.webp`).
   - *Cut pieces from a sheet*: one image with several drawings on it (four hair styles, four outfits). Each separate
     drawing is found, cut out and saved as its own file; captions are recognised and left out. Parts that belong
     together but don't touch (sandals under a dress, an earring beside a braid) are joined when they are closer than
     *Join parts within*; *Join* and *Split* fix what the automatic grouping got wrong.
3. **Place the pieces** that weren't drawn on the base's canvas. The fitting window opens on them after an import.
   Pieces from one sheet are drawn at one scale, so after the first is placed the rest start at the right size.
4. **Tidy a piece's picture.** A piece cut from a sheet sometimes carries part of the model it was drawn on (a neck
   inside a collar, a shadow), or has parts that belong behind the figure (hair that falls behind the shoulders).
   *Erase parts* in the fitting window, or the eraser button on the piece's card in the library, works on the picture
   as it sits on the figure:
   - *Erase* rubs parts out. *Send behind* draws them under the figure instead of over it. *Bring back* returns
     either to the front; while it is chosen, what was erased shows in red and what is behind the body in blue.
   - Each works as a *Brush* (drag over the piece; `[` and `]` size it) or on a *Whole patch*: click a patch of one
     colour to take all of it at once. *Tolerance* sets how alike its colours must be, and moving it takes the last
     patch again.
   - `Ctrl+Z` undoes a step. *Save the picture* writes new files and redraws every character wearing the piece. The
     first picture is kept, so anything can be brought back later, and *Bring everything back* returns the piece to
     it.
5. **Finish a piece**, so that it sits in the picture instead of on it. *Finish* in the fitting window shows each
   change on the figure as it is made, and *Save the finish* redraws every character wearing the piece. The finish
   holds on every base, and the piece's picture file is not changed.
   - *Shadow*: a soft shadow the piece casts on the figure and on what is worn under it, with the light from above.
     *Strength* sets how dark it is, *Spread* how far it reaches.
   - *Edge*: *Clean the rim* gives the outermost pixels the colour just inside them, which takes away a light or
     coloured halo left by the background a piece was cut from. *Pull in* takes pixels off all round; *Soften* fades
     the edge out over a few pixels. A piece an image generator drew can also have the figure it was drawn on taken
     out of it (see below).
   - *Colour*: brightness, contrast, saturation, warmth and hue. A piece an image generator drew can also be matched
     to the base (see below).

   The fitting window also warns when a piece is drawn larger than its own picture in the portrait or the token,
   where it will look soft.

## Dressing a character

Open the dressing room from the character sheet's header menu, or by right-clicking the actor in the sidebar.

- Click a piece to put it on; click it again to take it off. A slot holds one piece unless it is marked *several at
  once*.
- **Outfits** save what is being worn under a name. Click the name to try it on, the tick to wear it at once.
- **Token**: choose between a framed part and the whole figure. *Adjust the frame* to drag and size it. A GM can make a
  frame the base's usual one.
- **Apply** draws the portrait and token and sets them on the actor and its tokens. *Restore original art* takes the
  look off and puts back the art the actor had before.

Players can dress characters they own (a setting). Saving files needs the *Upload Files* permission, which players
usually lack: a player's change is drawn by the active GM's client, or when a GM next logs in.

Pictures are drawn at up to three times their size and then shrunk by averaging, which keeps edges smooth at any
size. When a piece is moved in the fitting window, or a setting changes the pictures, every character wearing it is redrawn.
A look that was drawn before is reused, so switching between a character's outfits is quick. An image file replaced
under its old name is the one change the library cannot see: after that, use **Redraw all characters** at the bottom of
the library.

## Slots and drawing order

A slot groups pieces and sets where they are drawn: higher *order* numbers on top. The body is 0, so a slot below 0 is
drawn behind the body. A new world starts with *Behind the body* (−10), *Clothing* (20), *Hair* (40) and *Accessories*
(60); add your own in the library (headwear, outerwear, held items).

A piece can also have a **behind** image, drawn under the body with the same placement: the back of a cloak, hair that
falls behind the shoulders.

## A new piece from an image generator

An image generator that edits a picture it is given can draw a new piece on a base figure. Click the wand on the
base's card in the library and describe what to add (*a long dark green travelling cloak with a hood, worn open*).
Then either:

**Have Gemini draw it.** Paste a Gemini API key (from [Google AI Studio](https://aistudio.google.com); the model
needs a paid plan) and click *Draw it*. The figure's picture and your description are sent from your browser to
Google's Gemini API, and the picture it draws comes straight back into the import window.

- This is the only thing the module ever sends outside your Foundry server, and only when you press *Draw it* or
  *Have Gemini cut it out*. What goes is the base figure's picture (or, for cutting out, the picture being imported)
  and the words of the request; no names, no world data.
- The key is kept in your browser only: not in the world's data, where players could read it. The trash button
  beside the field removes it. On Google's side the key can be restricted to your server's address.
- Each picture is charged to the key. *Size* sets how large a picture is asked for.
- The model is `gemini-nano-banana-3`; a module setting changes it when Google replaces it.

**Or carry it to a generator by hand.** *Save the template picture* (the figure on a flat colour, in a shape
generators draw in) and *Copy the request* that goes with it; give both to any generator, save the picture it draws,
and *Choose the picture it made*.

Either way the import window then finds what was added:

1. It takes out everything that is the same as the base, and keeps the rest as a piece that is already in its place
   on that base. *Same as the base* sets how different a spot must be to count as added; *Clean up* drops the thin
   outlines left where the figure was redrawn a pixel off.
2. With a key, *Have Gemini cut it out* asks Gemini to isolate the new piece instead (one more picture). It can tell
   a piece from the figure where the two are the same colour, which comparing cannot. Only the outline is taken from
   Gemini's answer; the colours stay those of the picture. If the cut-out does not line up, the window says so, and
   *Compare with the base instead* goes back.
3. The fitting window opens on the new piece. The generator's whole picture is kept as the piece's first picture, so
   the eraser there (*Tidy a piece's picture*, above) can rub out what is left of the figure, and *Bring back* any
   part of the piece that went with it.
4. A generator often shifts the colours a little. *Match the base*, under *Finish* in the fitting window, compares the
   figure in the generator's picture with the real one and corrects the piece's colours by the same amount.
5. A piece kept this way holds a little of the figure round its edge and in the gaps between its strands: skin, and
   the generator's white past the figure. Over the same figure it does not show; over clothing (hair over a robe, say)
   it makes a light rim. *Take out the figure it was drawn on*, under *Finish* → *Edge*, compares the piece with the
   base and takes the figure out, keeping the piece's own soft edge in its own colour. Like the rest of the finish it
   leaves the piece's picture file as it is.

How clean the piece comes out depends on how closely the generator kept to the figure. If it moved or redrew it, ask
again. A piece made this way is placed on the base it was drawn on; on another base it is placed by hand like any
other.

## Moving a library to another world

**Move this library**, near the bottom of the library window. *Export* saves every base, slot and piece with its
placements, and the pictures they use, as one `.zip` file on your computer. *Import* brings such a file into the
world it is opened in: what that world lacks is added, and for what it has already (the same id) you choose between
keeping what is there and replacing it with the file's. Bringing the same file in twice adds nothing twice.
Characters' looks and outfits are kept on the actors, and are not in the file.

## Sheets

The portrait is the whole figure, tall and narrow. A sheet that crops the portrait into a small frame would show the
middle of it, so where a sheet does that (`object-fit: cover`), Dressing Room points the crop at the face instead (the
middle of the token's frame). Turn this off per client in the settings.

## Macros and scripts

```js
const dr = game.modules.get('dressing-room').api;

dr.open(actor);                              // the dressing room
await dr.wearOutfit(actor, 'Battle robes');  // a saved outfit, by name
await dr.wear(actor, 'Royal ceremonial');    // put a piece on, or swap it (by name or id)
await dr.wear(actor, 'Torc', false);         // take a piece off
await dr.setLook(actor, { wear: ['court-arrangement', 'high-court-gown'], tokenMode: 'figure' });
await dr.removeLook(actor);                  // back to the original art
await dr.refresh(actor, { force: true });    // draw the pictures again

const { blob, name } = await dr.exportLibrary();   // the library and its pictures, as a ZIP
await dr.importLibrary(blob, { replace: true });   // such a file, into this world's library
dr.generator({ base: 'figure' });                  // the template window for a base (by id)
dr.edge({ base: 'figure' });                       // the window that cleans a base's edge
```

`actor` can be an Actor, a Token, or an actor's id or name. `dr.getLibrary()` returns the bases, slots and pieces;
`dr.core` exposes the image functions (splitting a sheet, removing a background, fit maths, the eraser's brush, a
piece's finish, cleaning a base's edge or taking a figure out of a piece drawn on it, finding what a generator added, building a Gemini request, reading and writing a library file).

## Where things are kept

- The library (bases, slots, pieces and their placements): a world setting.
- A character's look, outfits and original art: flags on the actor (`flags.dressing-room`).
- Imported images and the pictures drawn for characters: `worlds/<world>/dressing-room/` (`bases/`, `pieces/<slot>/`,
  `actors/<actor id>/`). Foundry has no way to delete files, so removing something from the library leaves its file.

## Development

No build step. `scripts/core/` is the image processing and data model, free of Foundry and the DOM:

```
npm test                                             # the core's unit tests (node --test)
node tools/headless.mjs tools/scenarios/smoke.mjs    # the whole flow through the windows, in a headless Foundry
node tools/headless.mjs tools/scenarios/more.mjs     # then: outfits, tokens on a scene, a player's seat, redrawing
node tools/headless.mjs tools/scenarios/edit.mjs     # then: the pin and the eraser, with the mouse
node tools/headless.mjs tools/scenarios/transfer.mjs # then: exporting the library and importing it again
node tools/headless.mjs tools/scenarios/generate.mjs # then: a template, and a piece from a made-up generator's picture
node tools/headless.mjs tools/scenarios/direct.mjs   # then: drawing and cutting out with Gemini, played by the script
node tools/headless.mjs tools/scenarios/finish.mjs   # then: finishing pieces, and how looks are drawn
node tools/headless.mjs tools/scenarios/edge.mjs     # then: cleaning a base's edge
node tools/headless.mjs tools/scenarios/separate.mjs # then: hair a generator drew, worn over a robe
```

`tools/headless.mjs` starts a Foundry of its own on a spare port with a data folder of its own (its header lists the
settings), so it never touches a world you play in. The later scenarios use the library `smoke.mjs` leaves behind.
`direct.mjs` answers every request to Google's address itself: no key is needed, and nothing leaves the machine.

## Licence

[MIT](LICENSE).
