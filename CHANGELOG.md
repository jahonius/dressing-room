# Changelog

## 0.6.0

- **Clean a base's edge**: the broom on a base's card in the library. A figure cut out of a white background keeps a
  thin light band round it, which shows as an outline on any backdrop but white; this takes it out of the picture.
  The band fades by how much of the background's colour is in each pixel, so dark line work stays. It is shown as it
  changes on a backdrop of your choice (blue makes a halo plainest), close up or whole, and can be compared with the
  picture as it was. *Pull in* and *Soften* work on the outline too.
- Saving gives the base a new picture and keeps the one it had: *Back to the original picture* undoes it, and
  cleaning again starts from the original. Pieces stay where they were placed. Every character on the base is drawn
  again, and an image generator's template shows the cleaned figure.
- A library moved to another world takes a base's original picture with it.
- **Hair over clothing**: *Take out the figure it was drawn on*, under *Finish* → *Edge*, for a piece an image
  generator drew on a base. What the import window keeps of a generator's picture holds a little of the figure round
  the piece and in the gaps between its strands (skin, and the generator's white past the figure), which shows as a
  light rim when the piece is worn over clothing. This compares the piece with the base it was drawn on and takes the
  figure out, keeping the piece's own soft edge in its own colour. Over the bare figure the piece looks as it did.

## 0.5.0

- **Finish a piece** in the fitting window, so it sits in the picture instead of on it. Each change shows on the
  figure as it is made. The finish is saved for the piece on every base, and its picture file is not changed.
  - A **shadow** it casts on the figure and on what is worn under it, with the light from above: *Strength* and
    *Spread*.
  - Its **edge**: *Clean the rim* (the halo of a background it was cut from), *Pull in* and *Soften*.
  - Its **colours**: brightness, contrast, saturation, warmth and hue.
  - **Match the base**, for a piece an image generator drew: compares the figure in the generator's picture with the
    real one, and corrects the piece's colours by the same amount.
- **Smoother pictures.** A look is drawn at up to three times the size of its picture and then shrunk by averaging.
  The browser's own shrinking could leave edges jagged or grainy, most of all in tokens. Every dressed character is
  drawn again once, the next time a GM logs in.
- The dressing room shows the look as its portrait will be drawn, finish and all.
- The fitting window warns when a piece is drawn larger than its own picture in the portrait or the token, where it
  will look soft.

## 0.4.0

- **Have Gemini draw a new piece**, from the template window: with a Gemini API key, *Draw it* sends the base
  figure's picture and your description to Google's Gemini API (`gemini-nano-banana-3`) and brings the picture it
  draws straight into the import window. The figure goes on a transparent background, and comes back on one.
- **Have Gemini cut the piece out**, in the import window: instead of comparing the picture with the base, Gemini is
  asked to isolate the new piece, and its outline is used. The colours stay the picture's own.
- The key is kept in the Gamemaster's browser, never in the world's data. Nothing is sent to Google except at those
  two buttons; carrying a template to a generator by hand works as before.
- A module setting names the Gemini model, for when Google replaces it.

## 0.3.0

- **Send parts of a piece behind the body**, in the eraser: hair that falls behind the shoulders, the back of a cloak.
  They are drawn under the figure instead of over it, from the same picture, and can be brought back to the front.
- **Erase, send behind or bring back a whole patch at a click**: a patch of one colour is taken all at once, with a
  tolerance for how alike its colours must be. The brush is still there.
- **Move a library to another world**: Export saves the bases, slots, pieces, placements and their pictures as one
  file; Import brings such a file in, adding what is missing and keeping or replacing what is there already.
- **A new piece from an image generator**, by hand: the wand on a base makes a template picture and a request to give
  to a generator; the picture it draws is brought back in, everything that is the same as the base is taken out, and
  the rest becomes a piece already in its place. The generator's whole picture is kept, so the eraser can bring back
  anything that was taken out with the figure. The module itself sends nothing anywhere.
- The import window takes a picture straight from this computer, as well as from the server's files.

## 0.2.0

- **Pin a spot** in the placing window: click a spot of the piece (a collar, a waistline) and it stays where it is on
  the figure while the piece is sized, turned or mirrored, by dragging, with the wheel or by typing numbers. Drag the
  pin to move it to another spot.
- **Erase parts of a piece's picture**, over the figure it has to sit on: a brush rubs out what should not show (a neck
  drawn inside a collar) and another brings it back, with undo. The result is saved as a new file and the first
  picture is kept, so anything erased can be brought back later. Characters wearing the piece are redrawn. Open it
  from the placing window or the eraser button on a piece in the library.
- The module is now under the MIT licence.

## 0.1.0

The first release.

- A library of base figures, pieces (hair, clothing, accessories, layers behind the body) and the slots they belong to.
- Layers drawn on a base's canvas line up by themselves; any other image is placed by hand once per base.
- An import window that cuts the separate drawings out of a sheet, leaves captions out, removes a flat background, and
  cuts a base figure out of its background.
- A dressing room for each character: a live preview, saved outfits, and a token that shows a framed part of the figure
  or all of it.
- The look is drawn into ordinary image files and set as the character's portrait and token image, so sheets and other
  modules show it. Players can dress characters they own; the Gamemaster's client draws the pictures for them.
