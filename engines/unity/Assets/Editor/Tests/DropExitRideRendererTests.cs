using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.Serialization;
using NUnit.Framework;
using UnityEngine;

// EditMode coverage for the classic Drop exit ride. A Drop note rides past the judgment line
// after start_time by offsetting only its visual children, fades out over the exit clock and
// hides its sprites while the Note transform and its CircleCollider2D stay pinned to the
// judgment line, so late hits still judge where the player expects.
public class DropExitRideRendererTests
{
    private const float StartTime = 2f;
    private const float IntroTime = 1f;
    private const float ScreenHeight = 10f; // fixture camera orthographicSize 5
    private const float NoteScale = 2f; // GameConfig.NoteTransformSizes fixture value

    private sealed class Fixture : IDisposable
    {
        public readonly Game Game;
        public readonly Note Click;
        public readonly Note Drag;
        public readonly DropClickNoteRenderer ClickRenderer;
        public readonly DropDragNoteRenderer DragRenderer;
        public readonly SpriteRenderer ClickRing;
        public readonly SpriteRenderer ClickFill;
        public readonly SpriteRenderer ClickCore;
        public readonly SpriteRenderer DragRing;
        public readonly SpriteRenderer DragFill;
        public readonly CircleCollider2D ClickCollider;
        public readonly CircleCollider2D DragCollider;

        // Pristine prefab-like local positions, distinct per child so a reset is observable.
        public readonly Vector3 ClickRingBase = new Vector3(0f, 0.25f, 0f);
        public readonly Vector3 ClickFillBase = new Vector3(0f, -0.25f, 0f);
        public readonly Vector3 ClickCoreBase = new Vector3(0f, 0.5f, 0f);
        public readonly Vector3 DragRingBase = new Vector3(0f, 0.3f, 0f);
        public readonly Vector3 DragFillBase = new Vector3(0f, -0.3f, 0f);

        private readonly List<GameObject> objects = new List<GameObject>();
        private readonly LocalPlayerSettings previousSettings;
        private readonly bool settingsOverridden;

        public Fixture()
        {
            // ClassicNoteRenderer reads the player settings; edit-mode tests run without a
            // loaded one, so install and restore a default settings object.
            previousSettings = Context.Player.Settings;
            settingsOverridden = true;
            DropDragGuardTests.SetProperty(Context.Player, nameof(Player.Settings),
                new LocalPlayerSettings());

            Game = Object("DropExitRideGame", false).AddComponent<Game>();

            // The renderers only need a chart model (time_base, note_list) plus Game.Chart's
            // model size; a fully initialized Chart is not required for rendering.
            var chartModel = new ChartModel { time_base = 480, size = 1 };
            var page = new ChartModel.Page { start_tick = 0, end_tick = 1600 };
            chartModel.page_list.Add(page);
            var chart = (Chart) FormatterServices.GetUninitializedObject(typeof(Chart));
            chart.Model = chartModel;
            DropDragGuardTests.SetProperty(Game, nameof(Game.Chart), chart);

            var state = (GameState) FormatterServices.GetUninitializedObject(typeof(GameState));
            typeof(GameState).GetField("<Mods>k__BackingField",
                    BindingFlags.NonPublic | BindingFlags.Instance)
                .SetValue(state, new HashSet<Mod>());
            DropDragGuardTests.SetProperty(Game, nameof(Game.State), state);

            var camera = Object("DropExitRideCamera", true).AddComponent<Camera>();
            camera.orthographic = true;
            camera.orthographicSize = ScreenHeight / 2f;
            camera.transform.position = new Vector3(0f, 0f, -10f);
            Game.camera = camera;

            DropDragGuardTests.SetProperty(Game, nameof(Game.Config), BuildConfig());

            // DropClick: prefab-shaped hierarchy with the Core layer.
            var clickObject = Object("DropClickNote", true);
            ClickCollider = clickObject.AddComponent<CircleCollider2D>();
            ClickCollider.radius = 1f;
            ClickRing = AddChild(clickObject.transform, "NoteRing", ClickRingBase);
            ClickFill = AddChild(clickObject.transform, "NoteFill", ClickFillBase);
            ClickCore = AddChild(clickObject.transform, "NoteCore", ClickCoreBase);
            var clickNote = clickObject.AddComponent<DropClickNote>();
            Click = Configure(clickNote, 1, NoteType.DropClick, chartModel, page);
            ClickRenderer = new DropClickNoteRenderer(clickNote);
            clickNote.Renderer = ClickRenderer;
            ClickRenderer.OnNoteLoaded();

            // DropDrag: same shape without the Core layer.
            var dragObject = Object("DropDragNote", true);
            DragCollider = dragObject.AddComponent<CircleCollider2D>();
            DragCollider.radius = 1f;
            DragRing = AddChild(dragObject.transform, "NoteRing", DragRingBase);
            DragFill = AddChild(dragObject.transform, "NoteFill", DragFillBase);
            var dragNote = dragObject.AddComponent<DropDragNote>();
            Drag = Configure(dragNote, 2, NoteType.DropDrag, chartModel, page);
            DragRenderer = new DropDragNoteRenderer(dragNote);
            dragNote.Renderer = DragRenderer;
            DragRenderer.OnNoteLoaded();
        }

        public void Time(float time)
        {
            DropDragGuardTests.SetProperty(Game, nameof(Game.Time), time);
        }

        public void Render()
        {
            ClickRenderer.OnLateUpdate();
            DragRenderer.OnLateUpdate();
        }

        private GameConfig BuildConfig()
        {
            var config = new GameConfig(Game);
            config.GlobalNoteSizeMultiplier = 1f;
            config.GlobalNoteOpacityMultiplier = 1f;
            config.GlobalRingColorOverride = Color.clear;
            foreach (var type in new[] { NoteType.DropClick, NoteType.DropDrag })
            {
                config.NoteTransformSizes[type] = NoteScale;
                config.NoteHitboxSizes[type] = 1f;
                config.NoteRingColors[type] = new[] { Color.white, Color.white };
                config.NoteFillColors[type] = new[] { Color.white, Color.white };
                config.GlobalFillColorsOverride[type] = new[] { Color.white, Color.white };
            }
            return config;
        }

        private Note Configure(Note note, int id, NoteType type, ChartModel chartModel,
            ChartModel.Page page)
        {
            var model = new ChartModel.Note
            {
                id = id,
                type = (int) type,
                start_time = StartTime,
                end_time = StartTime,
                intro_time = IntroTime,
                page_index = 0,
                opacity = 1.0
            };
            model.Override.OpacityMultiplier = 0.8f;
            chartModel.note_list.Add(model);
            chartModel.note_map[id] = model;

            DropDragGuardTests.SetProperty(note, nameof(Note.Game), Game);
            DropDragGuardTests.SetProperty(note, nameof(Note.Type), type);
            DropDragGuardTests.SetProperty(note, nameof(Note.Model), model);
            DropDragGuardTests.SetProperty(note, nameof(Note.Chart), chartModel);
            DropDragGuardTests.SetProperty(note, nameof(Note.Page), page);
            note.MissThreshold = type.GetDefaultMissThreshold();
            return note;
        }

        private static SpriteRenderer AddChild(Transform parent, string name, Vector3 localPosition)
        {
            var child = new GameObject(name);
            child.transform.SetParent(parent, false);
            child.transform.localPosition = localPosition;
            return child.AddComponent<SpriteRenderer>();
        }

        private GameObject Object(string name, bool active)
        {
            var go = new GameObject(name);
            go.SetActive(active);
            objects.Add(go);
            return go;
        }

        public void Dispose()
        {
            foreach (var go in objects) UnityEngine.Object.DestroyImmediate(go);
            if (settingsOverridden) DropDragGuardTests.SetProperty(Context.Player, nameof(Player.Settings), previousSettings);
        }
    }

    [Test]
    public void BeforeTheLineTheCapsuleKeepsClassicOpacityAndPose()
    {
        using (var fixture = new Fixture())
        {
            fixture.Time(StartTime - 0.05f);
            fixture.Render();

            // Configured opacity: chart/model opacity 1 x global 1 x the note override 0.8.
            Assert.That(fixture.ClickRing.color.a, Is.EqualTo(0.8f).Within(1e-5f));
            Assert.That(fixture.ClickFill.color.a, Is.EqualTo(0.8f).Within(1e-5f));
            Assert.That(fixture.ClickCore.color.a, Is.EqualTo(0.8f).Within(1e-5f));
            Assert.That(fixture.DragRing.color.a, Is.EqualTo(0.8f).Within(1e-5f));

            // 0.05s at 1000/1080 screen heights per second, 10 world units per screen height,
            // halved by the 2x note scale.
            var expected = DropNoteOffset.ComputeLocalOffset(fixture.Click);
            Assert.That(expected.y, Is.EqualTo(0.2314815f).Within(1e-4f));
            Assert.That(fixture.ClickRing.transform.localPosition,
                Is.EqualTo(fixture.ClickRingBase + expected));
            Assert.That(fixture.ClickFill.transform.localPosition,
                Is.EqualTo(fixture.ClickFillBase + expected));
            Assert.That(fixture.ClickCore.transform.localPosition,
                Is.EqualTo(fixture.ClickCoreBase + expected));
            Assert.That(fixture.DragRing.transform.localPosition,
                Is.EqualTo(fixture.DragRingBase + DropNoteOffset.ComputeLocalOffset(fixture.Drag)));
        }
    }

    [Test]
    public void AfterTheLineOnlyTheVisualChildrenRideAndFade()
    {
        using (var fixture = new Fixture())
        {
            var ride = DropNoteOffset.ExitRideSeconds(fixture.Click);
            Assert.That(ride, Is.EqualTo(0.15).Within(1e-9));

            fixture.Time(StartTime - 0.05f);
            fixture.Render();
            Assert.That(fixture.Click.transform.localScale.y, Is.EqualTo(NoteScale).Within(1e-5f),
                "the ride offset is expressed in Note-local space, so the scale matters");

            fixture.Time(StartTime + (float) (ride / 2));
            fixture.Render();

            // 0.075s at 1000/1080 screen heights per second = 0.6944 world units below the
            // line, i.e. 0.3472 in Note-local space.
            const float rideLocalY = 0.3472222f;
            Assert.That(fixture.ClickRing.transform.localPosition.y,
                Is.EqualTo(fixture.ClickRingBase.y - rideLocalY).Within(1e-4f),
                "the click capsule rides on past the line");
            Assert.That(fixture.ClickFill.transform.localPosition.y,
                Is.EqualTo(fixture.ClickFillBase.y - rideLocalY).Within(1e-4f));
            Assert.That(fixture.ClickCore.transform.localPosition.y,
                Is.EqualTo(fixture.ClickCoreBase.y - rideLocalY).Within(1e-4f));
            Assert.That(fixture.DragRing.transform.localPosition.y,
                Is.EqualTo(fixture.DragRingBase.y - rideLocalY).Within(1e-4f),
                "the drag capsule rides the same way");

            // The fade is linear over the ride: half way is half opacity.
            Assert.That(fixture.ClickRing.color.a, Is.EqualTo(0.4f).Within(1e-5f));
            Assert.That(fixture.ClickFill.color.a, Is.EqualTo(0.4f).Within(1e-5f));
            Assert.That(fixture.ClickCore.color.a, Is.EqualTo(0.4f).Within(1e-5f));
            Assert.That(fixture.DragRing.color.a, Is.EqualTo(0.4f).Within(1e-5f));
            Assert.That(fixture.DragFill.color.a, Is.EqualTo(0.4f).Within(1e-5f));

            // The judged object itself never moves: the effect and the hitbox stay at the line.
            Assert.That(fixture.Click.transform.localPosition, Is.EqualTo(Vector3.zero));
            Assert.That(fixture.Drag.transform.localPosition, Is.EqualTo(Vector3.zero));
            Assert.That(fixture.ClickCollider.enabled, Is.True);
            Assert.That(fixture.DragCollider.enabled, Is.True);
            Assert.That(fixture.ClickCollider.radius, Is.EqualTo(1f).Within(1e-6f));
        }
    }

    [Test]
    public void SpritesHideAfterTheRideButTheColliderStaysLive()
    {
        using (var fixture = new Fixture())
        {
            fixture.Time(StartTime + 0.16f); // ride (0.15s) complete, miss window still open
            fixture.Render();
            Assert.That(fixture.ClickRing.enabled, Is.False);
            Assert.That(fixture.ClickFill.enabled, Is.False);
            Assert.That(fixture.ClickCore.enabled, Is.False);
            Assert.That(fixture.DragRing.enabled, Is.False);
            Assert.That(fixture.DragFill.enabled, Is.False);
            Assert.That(fixture.ClickCollider.enabled, Is.True, "late hits must still judge");
            Assert.That(fixture.DragCollider.enabled, Is.True);

            fixture.Time(StartTime + 0.199f); // last moment inside the 0.2s drop miss window
            fixture.Render();
            Assert.That(fixture.ClickRing.enabled, Is.False);
            Assert.That(fixture.ClickCore.enabled, Is.False);
            Assert.That(fixture.DragRing.enabled, Is.False);
            Assert.That(fixture.ClickCollider.enabled, Is.True);
            Assert.That(fixture.DragCollider.enabled, Is.True);
        }
    }

    [Test]
    public void OnCollectRestoresThePristineChildPositions()
    {
        using (var fixture = new Fixture())
        {
            fixture.Time(StartTime + 0.075f);
            fixture.Render();
            Assert.That(fixture.ClickRing.transform.localPosition,
                Is.Not.EqualTo(fixture.ClickRingBase));
            Assert.That(fixture.DragRing.transform.localPosition,
                Is.Not.EqualTo(fixture.DragRingBase));

            fixture.ClickRenderer.OnCollect();
            fixture.DragRenderer.OnCollect();

            Assert.That(fixture.ClickRing.transform.localPosition, Is.EqualTo(fixture.ClickRingBase));
            Assert.That(fixture.ClickFill.transform.localPosition, Is.EqualTo(fixture.ClickFillBase));
            Assert.That(fixture.ClickCore.transform.localPosition, Is.EqualTo(fixture.ClickCoreBase));
            Assert.That(fixture.DragRing.transform.localPosition, Is.EqualTo(fixture.DragRingBase));
            Assert.That(fixture.DragFill.transform.localPosition, Is.EqualTo(fixture.DragFillBase));
        }
    }

    [Test]
    public void HideNotesModKeepsTheCapsuleHiddenThroughTheRide()
    {
        using (var fixture = new Fixture())
        {
            fixture.Game.State.Mods.Add(Mod.HideNotes);

            fixture.Time(StartTime - 0.05f);
            fixture.Render();
            Assert.That(fixture.ClickRing.enabled, Is.False);
            Assert.That(fixture.ClickFill.enabled, Is.False);
            Assert.That(fixture.ClickCore.enabled, Is.False);
            Assert.That(fixture.DragRing.enabled, Is.False);
            Assert.That(fixture.DragFill.enabled, Is.False);

            fixture.Time(StartTime + 0.075f);
            fixture.Render();
            Assert.That(fixture.ClickRing.enabled, Is.False, "the ride must not resurrect hidden notes");
            Assert.That(fixture.ClickCore.enabled, Is.False);
            Assert.That(fixture.DragRing.enabled, Is.False);
        }
    }
}
