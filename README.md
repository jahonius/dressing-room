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

1. **Add a base figure.** Choose the picture. If it has a flat background (a scan on paper, a grey backdrop) the
   import window removes it: adjust *Tolerance* until the figure is clean, and use *Clear a leftover patch* on anything
   left behind. Pockets of background enclosed by the figure (between an arm and the hip) are cleared too.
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
4. **Erase what should not show.** A piece cut from a sheet sometimes carries part of the model it was drawn on (a
   neck inside a collar, a shadow). *Erase parts* in the fitting window, or the eraser button on the piece's card in
   the library, turns the pointer into a brush over the piece as it sits on the figure: drag to rub parts out, *Bring
   back* to paint them in again, `Ctrl+Z` to undo a stroke, `[` and `]` to size the brush. *Save the picture* writes a
   new file and redraws every character wearing the piece. The first picture is kept, so anything erased can be
   brought back later, and *Bring everything back* returns the piece to it.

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

When a piece is moved in the fitting window, or a setting changes the pictures, every character wearing it is redrawn.
A look that was drawn before is reused, so switching between a character's outfits is quick. An image file replaced
under its old name is the one change the library cannot see: after that, use **Redraw all characters** at the bottom of
the library.

## Slots and drawing order

A slot groups pieces and sets where they are drawn: higher *order* numbers on top. The body is 0, so a slot below 0 is
drawn behind the body. A new world starts with *Behind the body* (−10), *Clothing* (20), *Hair* (40) and *Accessories*
(60); add your own in the library (headwear, outerwear, held items).

A piece can also have a **behind** image, drawn under the body with the same placement: the back of a cloak, hair that
falls behind the shoulders.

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
```

`actor` can be an Actor, a Token, or an actor's id or name. `dr.getLibrary()` returns the bases, slots and pieces;
`dr.core` exposes the image functions (splitting a sheet, removing a background, fit maths, the eraser's brush).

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
```

`tools/headless.mjs` starts a Foundry of its own on a spare port with a data folder of its own (its header lists the
settings), so it never touches a world you play in. `more.mjs` and `edit.mjs` use the library `smoke.mjs` leaves
behind.

## Licence

[MIT](LICENSE).
