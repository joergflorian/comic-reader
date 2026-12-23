# Baut den unsignierten Kurzbefehl „Comic-Papierkorb“: nach dem Ordner fragen, Eingabe zeilenweise teilen, jede Datei aus dem Ordner holen, löschen.
# Der Ordner wird bei jedem Lauf gewählt: fest eingetragen ließe er sich nicht für jedes Gerät mitliefern, und ohne Eintrag
# setzt „Kurzbefehle“ dort von selbst die Schleifenvariable ein.
# Danach auf einem Mac signieren und als kurzbefehl/comics-loeschen.shortcut ablegen:
#   shortcuts sign --mode anyone --input comics-loeschen.shortcut --output "Comic-Papierkorb.shortcut"
import plistlib, uuid

folder_id, split_id, file_id, loop = (str(uuid.uuid4()).upper() for _ in range(4))
token = lambda value: {'Value': value, 'WFSerializationType': 'WFTextTokenAttachment'}
action = lambda ident, **p: {'WFWorkflowActionIdentifier': 'is.workflow.actions.' + ident, 'WFWorkflowActionParameters': p}
item = {'Type': 'Variable', 'VariableName': 'Repeat Item'}

actions = [
    action('file.select', WFPickingMode='Folders', SelectMultiple=False, UUID=folder_id),
    action('text.split', text=token({'Type': 'ExtensionInput'}), UUID=split_id),
    action('repeat.each', GroupingIdentifier=loop, WFControlFlowMode=0,
           WFInput=token({'Type': 'ActionOutput', 'OutputUUID': split_id, 'OutputName': 'Split Text'})),
    action('documentpicker.open', UUID=file_id, WFShowFilePicker=False, WFFileErrorIfNotFound=False,
           WFFile=token({'Type': 'ActionOutput', 'OutputUUID': folder_id, 'OutputName': 'File'}),
           WFGetFilePath={'Value': {'string': '\ufffc', 'attachmentsByRange': {'{0, 1}': item}}, 'WFSerializationType': 'WFTextTokenString'}),
    action('file.delete', WFInput=token({'Type': 'ActionOutput', 'OutputUUID': file_id, 'OutputName': 'File'}), WFDeleteImmediatelyDelete=False),
    action('repeat.each', GroupingIdentifier=loop, WFControlFlowMode=2, UUID=str(uuid.uuid4()).upper()),
]
workflow = {
    'WFWorkflowClientVersion': '900', 'WFWorkflowMinimumClientVersion': 900, 'WFWorkflowMinimumClientVersionString': '900',
    'WFWorkflowIcon': {'WFWorkflowIconStartColor': 4282601983, 'WFWorkflowIconGlyphNumber': 59511},
    'WFWorkflowTypes': ['ActionExtension'],   # „Im Teilen-Menü anzeigen“ 'WFWorkflowInputContentItemClasses': ['WFStringContentItem'], 'WFWorkflowOutputContentItemClasses': [],
    'WFWorkflowHasShortcutInputVariables': True, 'WFWorkflowHasOutputFallback': False,
    'WFWorkflowImportQuestions': [],
    'WFWorkflowActions': actions,
}
with open('logs/kurzbefehl/comics-loeschen.shortcut', 'wb') as f:
    plistlib.dump(workflow, f, fmt=plistlib.FMT_BINARY)
back = plistlib.load(open('logs/kurzbefehl/comics-loeschen.shortcut', 'rb'))
print([a['WFWorkflowActionIdentifier'].split('actions.')[1] for a in back['WFWorkflowActions']])
