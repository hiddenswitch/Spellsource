using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using Spellsource.Battlefield;
using Spellsource.UI;
using TMPro;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.UI;

// Copy into Assets/Scripts/Editor in a disposable Spellsource Unity checkout.
// The prefab path can point to an archived revision placed inside Assets.
public static class ExportLargeCardLayers
{
    private const int Width = 216;
    private const int Height = 336;
    private const BindingFlags PrivateField = BindingFlags.NonPublic | BindingFlags.Instance;

    public static void Export()
    {
        var output = Environment.GetEnvironmentVariable("CARD_FACE_LAYER_DIR");
        if (string.IsNullOrEmpty(output)) throw new ArgumentException("Set CARD_FACE_LAYER_DIR");
        Directory.CreateDirectory(output);
        EditorSceneManager.NewScene(NewSceneSetup.EmptyScene);
        var camera = new GameObject("Camera").AddComponent<Camera>();
        camera.clearFlags = CameraClearFlags.SolidColor;
        camera.backgroundColor = Color.clear;
        camera.orthographic = true;
        camera.orthographicSize = Height / 2f;
        camera.transform.position = new Vector3(0f, 0f, -1000f);
        camera.farClipPlane = 1500f;
        camera.targetTexture = new RenderTexture(Width * 2, Height * 2, 24, RenderTextureFormat.ARGB32);
        var canvas = new GameObject("Canvas", typeof(RectTransform), typeof(Canvas)).GetComponent<Canvas>();
        canvas.renderMode = RenderMode.WorldSpace;
        canvas.worldCamera = camera;
        ((RectTransform)canvas.transform).sizeDelta = new Vector2(Width, Height);
        var prefabPath = Environment.GetEnvironmentVariable("CARD_FACE_PREFAB") ?? "Assets/Prefabs/Pixel/Large Card.prefab";
        var prefab = AssetDatabase.LoadAssetAtPath<EntityModelView>(prefabPath);
        var face = UnityEngine.Object.Instantiate(prefab, canvas.transform, false);
        var root = face.GetComponent<RectTransform>();
        root.anchoredPosition = Vector2.zero;
        root.localScale = Vector3.one;
        root.pivot = Vector2.one * .5f;
        var overlay = new GameObject("Authoring", typeof(RectTransform)).AddComponent<RogueRunAuthorCardOverlay>();
        typeof(RogueRunAuthorCardOverlay).GetField("m_CardType", PrivateField).SetValue(overlay, "MINION");
        var entity = typeof(RogueRunAuthorCardOverlay).GetMethod("BuildPreviewEntity", PrivateField)
            .Invoke(overlay, new object[]{"Fixture", "Aftermath: Draw a card.", "ANY"});
        typeof(EntityModelView).GetMethod("Refresh").Invoke(face, new[]{entity});
        foreach (var tip in face.GetComponentsInChildren<TooltipsController>(true)) tip.gameObject.SetActive(false);
        var tints = new Dictionary<Image, string>();
        foreach (var name in new[]{"Primary","Secondary","Highlight","Shadow"})
        {
            var holder = (ImageHolder)typeof(EntityModelView).GetField("m_"+name+"Filled", PrivateField).GetValue(face);
            foreach (var image in (Image[])typeof(ImageHolder).GetField("m_Images", PrivateField).GetValue(holder) ?? Array.Empty<Image>())
                if (image) tints[image] = name.ToLowerInvariant();
            if (holder.primaryImage) tints[holder.primaryImage] = name.ToLowerInvariant();
            holder.color = Color.white;
        }
        LayoutRebuilder.ForceRebuildLayoutImmediate(root);
        Canvas.ForceUpdateCanvases();
        foreach (var graphic in face.GetComponentsInChildren<Graphic>(true)) graphic.enabled = false;
        var images = face.GetComponentsInChildren<Image>(true);
        for (var index = 0; index < images.Length; index++)
        {
            var image = images[index];
            var path = AnimationUtility.CalculateTransformPath(image.transform, root);
            if (!image.sprite || image.name == "Sprite" || path.Contains("Tooltip")) continue;
            File.WriteAllText(Path.Combine(output,index+".txt"),path+"\n"+(tints.TryGetValue(image,out var tint)?tint:""));
            if (path.Contains("Icon Tray/"))
            {
                var sprite = image.sprite;
                var atlas = sprite.texture;
                var buffer = RenderTexture.GetTemporary(atlas.width, atlas.height, 0, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
                Graphics.Blit(atlas, buffer);
                Save(buffer, sprite.textureRect, Path.Combine(output,"icon-"+index+".png"));
                RenderTexture.ReleaseTemporary(buffer);
            }
            else if (image.gameObject.activeInHierarchy)
            {
                image.enabled = true;
                Canvas.ForceUpdateCanvases();
                camera.Render();
                var target = camera.targetTexture;
                Save(target,new Rect(0,0,target.width,target.height),Path.Combine(output,index+".png"));
                image.enabled = false;
            }
        }
        // The tray's runtime outline graphic can extend beyond the sprite rect.
        // Render each assembled widget at its authored scale and retain that overhang.
        var tray = face.GetComponentInChildren<CardIconTrayLayout>(true);
        var children = tray.transform.Cast<Transform>().ToArray();
        foreach (var child in children) child.gameObject.SetActive(false);
        foreach (var child in children)
        {
            var image = child.GetComponent<Image>();
            var index = Array.IndexOf(images, image);
            if (!image || !image.sprite || index < 0) continue;
            child.gameObject.SetActive(true);
            foreach (var graphic in child.GetComponentsInChildren<Graphic>(true))
                graphic.enabled = !(graphic is TMP_Text);
            foreach (var component in child.GetComponentsInChildren<MonoBehaviour>(true))
                if (component.GetType().Name == "SpriteOutline" && component.isActiveAndEnabled)
                    component.GetType().GetMethod("Regenerate").Invoke(component,null);
            LayoutRebuilder.ForceRebuildLayoutImmediate(root);
            Canvas.ForceUpdateCanvases();
            var corners = new Vector3[4];
            image.rectTransform.GetWorldCorners(corners);
            var topLeft = camera.WorldToViewportPoint(corners[1]);
            File.WriteAllText(Path.Combine(output,"tray-"+index+".txt"),Mathf.RoundToInt(topLeft.x * Width)+" "+Mathf.RoundToInt((1-topLeft.y)*Height));
            camera.Render();
            var target = camera.targetTexture;
            Save(target,new Rect(0,0,target.width,target.height),Path.Combine(output,"tray-"+index+".png"));
            child.gameObject.SetActive(false);
        }
    }

    private static void Save(RenderTexture buffer, Rect rect, string path)
    {
        RenderTexture.active = buffer;
        var texture = new Texture2D((int)rect.width,(int)rect.height,TextureFormat.RGBA32,false);
        texture.ReadPixels(rect,0,0);
        texture.Apply();
        File.WriteAllBytes(path,texture.EncodeToPNG());
        UnityEngine.Object.DestroyImmediate(texture);
        RenderTexture.active = null;
    }
}
