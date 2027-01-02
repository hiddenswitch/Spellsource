import io
from pathlib import Path
import sys
import unittest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "battlefield"))
from jaggies import scan


def stairs(runs, *, bg=(10,10,10,255), fg=(220,230,255,255), rotate=False):
    img = Image.new("RGBA", (sum(runs),len(runs)+4),bg)
    x = 0
    for y,length in enumerate(runs):
        for i in range(length):
            for row in range(y+2,img.height):
                img.putpixel((x+i,row), fg)
        x += length
    data = io.BytesIO()
    (img.transpose(Image.Transpose.ROTATE_90) if rotate else img).save(data,"PNG")
    return data


class TestJaggies(unittest.TestCase):
    def test_balanced_steps_and_curves(self):
        for shape in ([2]*9, [1,2]*5, [3,2,1,1,1], [4,2,1,2,2], [1,3,1]):
            self.assertFalse(scan(stairs(shape))["findings"],shape)

    def test_interior_edges_silhouettes_and_both_axes(self):
        for rotate in (True,False):
            for shape in ([1,1,3,1,2],[3,2,1,3,2]):
                for bg in ((0,0,0,255),(255,255,255,0)):
                    with self.subTest(rotate=rotate,shape=shape,bg=bg):
                        first = scan(stairs(shape,bg=bg,rotate=rotate))
                        self.assertEqual(first,scan(stairs(shape,rotate=rotate,bg=bg)))
                        self.assertEqual(len(first["findings"]),1)
                        f = first["findings"][0]
                        self.assertIn(f["lengths"],[shape[1:-1],shape[1:-1][::-1]])
                        self.assertEqual("alpha" in f["pair"],not bg[3])
                        self.assertTrue(all(0 <= x < first["width"] and 0 <= y < first["height"] for x,y in f["pixels"]))

    def test_low_contrast_and_notch(self):
        self.assertFalse(scan(stairs([2,1,4,1,2],fg=(12,14,12,255)))["findings"])
        img = Image.new("RGB",(16,9),"black")
        for x in range(16):
            for y in range(3 + int(x==7),9):
                img.putpixel((x,y),(255,255,255))
        data = io.BytesIO()
        img.save(data,"PNG")
        self.assertEqual(scan(data)["findings"][0]["kind"],"notch")
