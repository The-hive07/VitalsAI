import io
import unittest

from server import parse_marker_csv


class MarkerCsvImportTests(unittest.TestCase):
    def setUp(self):
        self.csv_bytes = (
            b"Blood_glucose,HbA1C,Systolic_BP,Diastolic_BP,LDL,HDL,"
            b"Triglycerides,Haemoglobin,MCV,Condition\n"
            b"107.38,4.93,109.25,74.1,129.2,52.11,68.84,10.17,61.54,Anemia\n"
            b"108.65,5.43,92.61,62.02,51.18,44.06,78.82,12.29,91.04,Fit\n"
        )

    def test_maps_marker_columns_and_preserves_labels_without_inventing_demographics(self):
        records = parse_marker_csv(io.BytesIO(self.csv_bytes), doctor_id=7)

        patient_id, name, patient = records[0]
        self.assertEqual(len(records), 2)
        self.assertEqual(patient_id, patient["id"])
        self.assertTrue(patient_id.startswith("HM-7-"))
        self.assertEqual(name, "Record 00001")
        self.assertEqual(patient["glucose"], 107.38)
        self.assertEqual(patient["hba1c"], 4.93)
        self.assertEqual(patient["systolic"], 109.25)
        self.assertEqual(patient["diastolic"], 74.1)
        self.assertEqual(patient["hemoglobin"], 10.17)
        self.assertEqual(patient["mcv"], 61.54)
        self.assertEqual(patient["targetCondition"], "Anemia")
        self.assertIsNone(patient["age"])
        self.assertIsNone(patient["sex"])

    def test_ids_are_repeatable_for_the_same_import_but_scoped_to_doctor(self):
        first = parse_marker_csv(io.BytesIO(self.csv_bytes), doctor_id=7)
        repeated = parse_marker_csv(io.BytesIO(self.csv_bytes), doctor_id=7)
        other_doctor = parse_marker_csv(io.BytesIO(self.csv_bytes), doctor_id=8)

        self.assertEqual([row[0] for row in first], [row[0] for row in repeated])
        self.assertNotEqual(first[0][0], other_doctor[0][0])

    def test_rejects_missing_marker_columns_and_invalid_numeric_values(self):
        with self.assertRaisesRegex(ValueError, "missing required health-marker columns"):
            parse_marker_csv(io.BytesIO(b"Blood_glucose,Condition\n100,Fit\n"), doctor_id=7)

        invalid_number = self.csv_bytes.replace(b"107.38", b"not-a-number", 1)
        with self.assertRaisesRegex(ValueError, "invalid number"):
            parse_marker_csv(io.BytesIO(invalid_number), doctor_id=7)


if __name__ == "__main__":
    unittest.main()
