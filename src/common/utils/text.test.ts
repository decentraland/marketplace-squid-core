import { optionalText, toAsciiLowerCase } from "./text";

describe("toAsciiLowerCase", () => {
  let text: string;

  describe("when the text has capitals from A to Z", () => {
    beforeEach(() => {
      text = "VOLTZ Genesis Drop";
    });

    it("should lowercase them", () => {
      expect(toAsciiLowerCase(text)).toBe("voltz genesis drop");
    });
  });

  describe("when the text has accented capitals", () => {
    beforeEach(() => {
      text = "HACKATHON INNOVACIÓN";
    });

    it("should keep their case, as the subgraph does", () => {
      expect(toAsciiLowerCase(text)).toBe("hackathon innovaciÓn");
    });
  });

  describe("when the text has non-Latin capitals and symbols", () => {
    beforeEach(() => {
      text = "ALLIΞ’S GAMΞ 💎 #ØØ";
    });

    it("should lowercase only the letters from A to Z", () => {
      expect(toAsciiLowerCase(text)).toBe("alliΞ’s gamΞ 💎 #ØØ");
    });
  });

  describe("when the text is empty", () => {
    beforeEach(() => {
      text = "";
    });

    it("should return it empty", () => {
      expect(toAsciiLowerCase(text)).toBe("");
    });
  });
});

describe("optionalText", () => {
  let text: string | null | undefined;

  describe("when the text is empty", () => {
    beforeEach(() => {
      text = "";
    });

    it("should return null, as the subgraph stores it", () => {
      expect(optionalText(text)).toBeNull();
    });
  });

  describe("when the text is missing", () => {
    beforeEach(() => {
      text = undefined;
    });

    it("should return null", () => {
      expect(optionalText(text)).toBeNull();
    });
  });

  describe("when the text has content", () => {
    beforeEach(() => {
      text = "QmHash";
    });

    it("should return it as it is", () => {
      expect(optionalText(text)).toBe("QmHash");
    });
  });
});
